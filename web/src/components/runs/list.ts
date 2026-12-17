/** The runs list (ticket B02): reads filters from the URL, fetches /api/v1/runs and draws the table. */
import { getJson } from '../../lib/api.ts';
import { chip, fill, h, problem } from './dom.ts';
import { ago, detailHref, duration, emptyText, filterQuery, filtersFrom, label, nameOf, runsApiPath, shortSha, tone, type Filters, type RunsBody } from './model.ts';

const form = document.querySelector<HTMLFormElement>('[data-runs-filters]');
const region = document.querySelector<HTMLElement>('[data-runs-list]');
const countEl = document.querySelector<HTMLElement>('[data-runs-count]');

function setForm(f: Filters): void {
  if (!form) return;
  for (const k of ['outcome', 'trigger', 'mode', 'q'] as const) {
    const el = form.elements.namedItem(k) as HTMLInputElement | HTMLSelectElement | null;
    if (el) el.value = f[k];
  }
}

function readForm(): Filters {
  return filtersFrom(form ? new URLSearchParams(new FormData(form) as unknown as Record<string, string>) : location.search);
}

function table(body: RunsBody): HTMLElement {
  const rows = body.runs.map((r) =>
    h(
      'tr',
      {},
      h('td', {}, chip(tone(r.outcome), label(r.outcome))),
      h('td', { class: 'rn-id' }, h('a', { href: detailHref({ run: r.id }) }, r.id)),
      h('td', {}, `${r.passed} of ${r.total} passed`, r.failed ? h('span', { class: 'rn-bad-t' }, ` · ${r.failed} failed`) : null),
      h('td', {}, nameOf(r.trigger)),
      h('td', {}, nameOf(r.mode)),
      h('td', { class: 'rn-mono' }, shortSha(r.commit)),
      h('td', { class: 'rn-muted' }, h('time', { datetime: r.started_at, title: r.started_at }, ago(r.started_at))),
      h('td', { class: 'rn-muted rn-num' }, duration(r.duration_ms)),
    ),
  );
  const heads = ['Outcome', 'Run', 'Tests', 'Trigger', 'Mode', 'Commit', 'Started', 'Took'];
  return h(
    'div',
    { class: 'rn-scroll' },
    h('table', { class: 'rn-table' }, h('caption', { class: 'vh' }, 'Runs, newest first'), h('thead', {}, h('tr', {}, heads.map((t) => h('th', { scope: 'col' }, t)))), h('tbody', {}, rows)),
  );
}

let seq = 0;
async function load(f: Filters): Promise<void> {
  if (!region) return;
  const mine = ++seq;
  region.setAttribute('aria-busy', 'true');
  const res = await getJson<RunsBody>(runsApiPath(f));
  if (mine !== seq) return;
  if (!res.ok) {
    fill(region, problem('Runs could not load', res.message));
    if (countEl) countEl.textContent = '';
    return;
  }
  const body = res.data;
  if (countEl) countEl.textContent = body.runs.length === body.total ? `${body.total} runs` : `${body.runs.length} of ${body.total} runs`;
  if (!body.runs.length) {
    const e = emptyText(f, body.total);
    fill(region, problem(e.title, e.body));
    return;
  }
  fill(region, table(body));
}

function apply(): void {
  const f = readForm();
  history.replaceState(null, '', `${location.pathname}${filterQuery(f)}`);
  void load(f);
}

const start = filtersFrom(location.search);
setForm(start);
void load(start);

if (form) {
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    apply();
  });
  form.addEventListener('change', apply);
  let t: ReturnType<typeof setTimeout> | undefined;
  form.addEventListener('input', (e) => {
    if ((e.target as HTMLElement).getAttribute('name') !== 'q') return;
    clearTimeout(t);
    t = setTimeout(apply, 250);
  });
  form.addEventListener('reset', () => setTimeout(apply, 0));
}
