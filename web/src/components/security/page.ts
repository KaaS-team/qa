// Browser script for the security and a11y page: fetches /api/v1/security once and draws findings by severity for
// the filter in `?mode=`. Text goes in with textContent only, so nothing from the API is parsed as markup.
import { getJson } from '../../lib/api.ts';
import {
  MODE_LABEL,
  SEVERITIES,
  SEVERITY_LABEL,
  countsFor,
  filterFromSearch,
  groupBySeverity,
  severityTone,
  whereOf,
  type Finding,
  type SecurityData,
} from './model.ts';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function findingItem(f: Finding): HTMLElement {
  const li = el('li', 'finding');
  const head = el('div', 'f-head');
  head.append(el('span', `chip t-${severityTone(f.severity)}`, SEVERITY_LABEL[f.severity]), el('strong', undefined, f.title));
  li.append(head);
  const meta = el('p', 'f-meta muted');
  const mode = f.mode === 'security' || f.mode === 'a11y' ? MODE_LABEL[f.mode] : f.mode;
  meta.textContent = [mode, f.kind, whereOf(f), `run ${f.run_id}`].filter(Boolean).join(' · ');
  li.append(meta);
  if (f.detail) {
    const more = el('details');
    more.append(el('summary', undefined, 'Details'), el('p', 'f-detail', f.detail));
    li.append(more);
  }
  return li;
}

function draw(root: HTMLElement, data: SecurityData): void {
  const filter = filterFromSearch(location.search);
  for (const a of root.querySelectorAll<HTMLAnchorElement>('[data-filter]')) {
    if (a.dataset.filter === filter) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  const counts = countsFor(data, filter);
  const tiles = root.querySelector<HTMLElement>('[data-counts]');
  if (tiles) {
    tiles.replaceChildren(
      ...SEVERITIES.map((s) => {
        const t = el('div', `tile s-${s}`);
        t.append(el('span', 'tile-label', SEVERITY_LABEL[s]), el('strong', 'tile-value', String(counts[s])));
        return t;
      }),
    );
    tiles.removeAttribute('hidden');
  }
  const groups = groupBySeverity(data.findings, filter);
  const list = root.querySelector<HTMLElement>('[data-groups]');
  const empty = root.querySelector<HTMLElement>('[data-empty]');
  if (groups.length === 0) {
    empty?.removeAttribute('hidden');
    list?.replaceChildren();
    return;
  }
  empty?.setAttribute('hidden', '');
  list?.replaceChildren(
    ...groups.map((g) => {
      const sec = el('section', 'group');
      sec.append(el('h2', undefined, `${SEVERITY_LABEL[g.severity]} (${g.findings.length})`));
      const ul = el('ul', 'list');
      ul.append(...g.findings.map(findingItem));
      sec.append(ul);
      return sec;
    }),
  );
}

async function main(): Promise<void> {
  const root = document.querySelector<HTMLElement>('[data-security]');
  if (!root) return;
  const status = root.querySelector<HTMLElement>('[data-status]');
  const res = await getJson<SecurityData>('security');
  if (!res.ok) {
    if (status) status.textContent = `Could not load findings. ${res.message}`;
    root.dataset.state = 'error';
    return;
  }
  status?.remove();
  draw(root, res.data);
  root.dataset.state = 'ready';
}

void main();
