/**
 * The Issues page in the browser: fetch the board once, then switch tabs without refetching. Builds DOM nodes and
 * sets textContent only, so a finding title can never become markup. Bundled to a file by Astro, so the
 * page CSP needs no 'unsafe-inline'.
 */
import { getJson } from '../../lib/api.ts';
import { dedupeLine, rowsFor, syncLines, tabFromHash, TABS, type Board, type Row, type Status } from './view.ts';

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

const TONE: Record<Row['severity'], string> = { critical: 'bad', major: 'bad', minor: 'warn', info: 'mute' };

function rowEl(r: Row): HTMLLIElement {
  const li = el('li', 'iss-row');
  li.dataset.fingerprint = r.fingerprint;
  const head = el('div', 'iss-head');
  head.append(el('span', `iss-chip t-${TONE[r.severity]}`, r.severity), el('span', 'iss-title', r.title));
  const meta = el('div', 'iss-meta');
  meta.append(el('span', undefined, r.where), el('span', r.deduped ? 'iss-dup' : undefined, r.seen), el('span', undefined, r.state));
  if (r.ticket) {
    if (r.ticket.href) {
      const a = el('a', 'iss-ticket', r.ticket.label);
      a.href = r.ticket.href;
      a.rel = 'noopener noreferrer';
      a.target = '_blank';
      meta.append(a);
    } else meta.append(el('span', 'iss-ticket', r.ticket.label));
  }
  li.append(head, meta);
  return li;
}

function show(root: HTMLElement, board: Board, tab: Status): void {
  for (const b of root.querySelectorAll<HTMLButtonElement>('[data-tab]')) {
    const on = b.dataset.tab === tab;
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
  }
  const list = root.querySelector<HTMLElement>('[data-list]');
  const empty = root.querySelector<HTMLElement>('[data-empty]');
  if (!list || !empty) return;
  const rows = rowsFor(board, tab);
  list.replaceChildren(...rows.map(rowEl));
  list.hidden = rows.length === 0;
  empty.hidden = rows.length > 0;
  empty.textContent = TABS.find((t) => t.id === tab)?.empty ?? '';
}

async function main(): Promise<void> {
  const root = document.querySelector<HTMLElement>('[data-issues]');
  if (!root) return;
  const status = root.querySelector<HTMLElement>('[data-status]');
  const res = await getJson<Board>('issues-board');
  if (!res.ok) {
    if (status) status.textContent = `Could not load issues. ${res.message}`;
    return;
  }
  const board = res.data;
  if (status) status.hidden = true;
  for (const t of TABS) {
    const c = root.querySelector<HTMLElement>(`[data-count="${t.id}"]`);
    if (c) c.textContent = String(board.counts[t.id]);
  }
  const dedupe = root.querySelector<HTMLElement>('[data-dedupe]');
  if (dedupe) dedupe.textContent = dedupeLine(board);
  const sync = root.querySelector<HTMLElement>('[data-sync]');
  if (sync) sync.replaceChildren(...syncLines(board).map((l) => el('li', undefined, l)));
  root.querySelector<HTMLElement>('[data-summary]')?.removeAttribute('hidden');
  root.querySelector<HTMLElement>('[data-panel]')?.removeAttribute('hidden');

  let tab = tabFromHash(location.hash);
  const go = (next: Status, focus = false): void => {
    tab = next;
    if (location.hash !== `#${next}`) history.replaceState(null, '', `#${next}`);
    show(root, board, tab);
    if (focus) root.querySelector<HTMLButtonElement>(`[data-tab="${next}"]`)?.focus();
  };
  for (const b of root.querySelectorAll<HTMLButtonElement>('[data-tab]')) {
    b.addEventListener('click', () => go(tabFromHash(b.dataset.tab ?? '')));
    b.addEventListener('keydown', (e) => {
      const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      const i = TABS.findIndex((t) => t.id === tab);
      go(TABS[(i + step + TABS.length) % TABS.length]!.id, true);
    });
  }
  addEventListener('hashchange', () => go(tabFromHash(location.hash)));
  show(root, board, tab);
}

void main();
