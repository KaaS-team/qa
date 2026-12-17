/**
 * The pull requests page in the browser: fetch /api/v1/prs, draw one card per verdict, and poll again while any
 * checklist still has pending lines. Text only goes in through textContent, so a PR field can never become markup.
 */
import { FILTERS, loadPrs, type Outcome, type PrView, type Tone } from './model.ts';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const chip = (label: string, tone: Tone, dot = true): HTMLElement => el('span', `pr-chip t-${tone}${dot ? ' dot' : ''}`, label);

function card(v: PrView): HTMLElement {
  const li = el('li', 'pr-card');
  li.dataset.key = v.key;
  const head = el('div', 'pr-head');
  const name = el('div', 'pr-name');
  name.append(el('strong', undefined, v.title), el('span', 'pr-repo', v.repo), el('code', 'pr-sha', v.sha));
  const badges = el('div', 'pr-badges');
  badges.append(chip(v.outcome.label, v.outcome.tone));
  if (v.risk) badges.append(chip(v.risk.label, v.risk.tone, false));
  if (v.live) badges.append(chip('Live', 'info'));
  head.append(name, badges);
  li.append(head);
  if (v.summary) li.append(el('p', 'pr-summary', v.summary));
  const details = el('details', 'pr-check');
  if (v.live || v.outcome.tone === 'bad') details.open = true;
  details.append(el('summary', undefined, `Checklist: ${v.progress}`));
  const list = el('ul', 'pr-lines');
  for (const l of v.lines) {
    const row = el('li', `pr-line t-${l.tone}`);
    row.append(el('span', 'pr-mark', l.mark), el('span', 'pr-flow', l.flow), el('code', 'pr-test', l.testId), el('span', 'pr-word', l.word));
    list.append(row);
  }
  details.append(list);
  li.append(details);
  return li;
}

function start(root: HTMLElement): void {
  const listEl = root.querySelector<HTMLElement>('[data-prs-list]')!;
  const emptyEl = root.querySelector<HTMLElement>('[data-prs-empty]')!;
  const errorEl = root.querySelector<HTMLElement>('[data-prs-error]')!;
  const filterEl = root.querySelector<HTMLSelectElement>('[data-prs-filter]')!;
  const statusEl = root.querySelector<HTMLElement>('[data-prs-status]')!;
  let timer: ReturnType<typeof setTimeout> | undefined;

  for (const f of FILTERS) filterEl.append(new Option(f.label, f.value));
  const initial = new URLSearchParams(location.search).get('outcome') ?? '';
  filterEl.value = FILTERS.some((f) => f.value === initial) ? initial : '';

  async function refresh(): Promise<void> {
    clearTimeout(timer);
    const r = await loadPrs(filterEl.value as '' | Outcome);
    listEl.hidden = r.state !== 'list';
    emptyEl.hidden = r.state !== 'empty';
    errorEl.hidden = r.state !== 'error';
    if (r.state === 'error') errorEl.textContent = `${r.message} Pull requests show here once the dashboard answers.`;
    if (r.state === 'list') {
      const open = new Set([...listEl.querySelectorAll<HTMLElement>('li.pr-card')].filter((c) => c.querySelector('details')?.open).map((c) => c.dataset.key));
      listEl.replaceChildren(...r.rows.map(card));
      for (const c of listEl.querySelectorAll<HTMLElement>('li.pr-card')) if (open.has(c.dataset.key)) c.querySelector('details')!.open = true;
    }
    statusEl.textContent = r.state === 'list' && r.poll ? 'Updating live while checks run.' : '';
    if (r.state === 'list' && r.poll) timer = setTimeout(refresh, r.poll);
  }

  filterEl.addEventListener('change', () => {
    const url = new URL(location.href);
    if (filterEl.value) url.searchParams.set('outcome', filterEl.value);
    else url.searchParams.delete('outcome');
    history.replaceState(null, '', url);
    void refresh();
  });
  void refresh();
}

const root = document.querySelector<HTMLElement>('[data-prs]');
if (root) start(root);
