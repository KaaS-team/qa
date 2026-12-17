/**
 * Browser rendering for the home and insights pages. Every string from the API goes in as text, never as HTML,
 * and charts are SVG attributes, never style attributes, so the page CSP holds.
 */
import {
  coverageBars,
  flakyName,
  flakyNote,
  lastNightView,
  shortDate,
  sparkPoints,
  timeSavedStats,
  trendNote,
  type CoverageDay,
  type FlakyTest,
  type HomeBody,
  type InsightsBody,
  type TaskCard,
} from './view.ts';

const SVG = 'http://www.w3.org/2000/svg';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

function text(attrs: Record<string, string | number>, words: string): SVGElement {
  const t = svg('text', attrs);
  t.textContent = words;
  return t;
}

function svg(tag: string, attrs: Record<string, string | number>): SVGElement {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
}

function note(text: string): HTMLParagraphElement {
  return el('p', 'iq-note', text);
}

function taskCard(t: TaskCard): HTMLAnchorElement {
  const a = el('a', `iq-task iq-${t.tone}`);
  a.href = t.href;
  a.append(el('span', 'iq-task-title', t.title), el('span', 'iq-task-detail', t.detail));
  return a;
}

export function renderTasks(root: Element, tasks: TaskCard[]): void {
  if (tasks.length === 0) {
    root.replaceChildren(note('Nothing needs you. Every test passed last time and no issue is open.'));
    return;
  }
  root.replaceChildren(...tasks.map(taskCard));
}

export function renderTrend(root: Element, trend: HomeBody['trend']): void {
  const w = 240;
  const h = 56;
  const box = el('div', 'iq-trend');
  if (trend.length) {
    const chart = svg('svg', { viewBox: `0 0 ${w} ${h}`, width: w, height: h, role: 'img', 'aria-label': `Coverage per day, ${trendNote(trend)}` });
    chart.setAttribute('class', 'iq-spark');
    chart.append(svg('polyline', { points: sparkPoints(trend.map((p) => p.percent), w, h), fill: 'none' }));
    const last = trend[trend.length - 1]!;
    box.append(el('span', 'iq-big', `${last.percent}%`), chart);
  }
  root.replaceChildren(box, note(trendNote(trend)));
}

export function renderLastNight(root: Element, run: HomeBody['last_night']): void {
  const v = lastNightView(run);
  if (!v || !run) {
    root.replaceChildren(note('No scheduled run yet. Add a schedule and the nightly result shows here.'));
    return;
  }
  const a = el('a', `iq-night iq-${v.tone}`);
  a.href = v.href;
  a.append(el('span', 'iq-task-title', v.headline), el('span', 'iq-task-detail', v.detail), el('span', 'iq-meta', `${run.id}, ${shortDate(run.started_at)}`));
  root.replaceChildren(a);
}

export function renderHome(root: ParentNode, body: HomeBody): void {
  const pick = (id: string) => root.querySelector(`[data-slot="${id}"]`);
  const tasks = pick('tasks');
  const trend = pick('trend');
  const night = pick('last-night');
  if (tasks) renderTasks(tasks, body.tasks);
  if (trend) renderTrend(trend, body.trend);
  if (night) renderLastNight(night, body.last_night);
}

export function renderCoverage(root: Element, days: CoverageDay[]): void {
  if (days.length === 0) {
    root.replaceChildren(note('No finished runs yet.'));
    return;
  }
  // Drawn at the card's own width so text keeps its size: a 0, 50 and 100% scale on the left, the percent over
  // each bar and its day under it.
  const m = { left: 44, top: 20, bottom: 24 };
  const w = Math.max(320, Math.round(root.getBoundingClientRect().width) || 640);
  const plot = w - m.left;
  const h = 140;
  const chart = svg('svg', { viewBox: `0 0 ${w} ${h + m.top + m.bottom}`, width: w, height: h + m.top + m.bottom, role: 'img', 'aria-label': `Share of tests that ran, per day. ${days.map((d) => `${shortDate(d.date)} ${d.percent}%`).join(', ')}.` });
  chart.setAttribute('class', 'iq-bars');
  const g = svg('g', { transform: `translate(${m.left} ${m.top})` });
  for (const pct of [0, 50, 100]) {
    const y = h - (h * pct) / 100;
    g.append(svg('line', { x1: 0, x2: plot, y1: y, y2: y, class: pct === 0 ? 'iq-base' : 'iq-grid' }), text({ x: -8, y: y + 4, 'text-anchor': 'end', class: 'iq-tick' }, `${pct}%`));
  }
  for (const b of coverageBars(days, plot, h)) {
    const r = svg('rect', { x: b.x, y: b.y, width: b.width, height: b.height, rx: 2 });
    const title = svg('title', {});
    title.textContent = b.label;
    r.append(title);
    const mid = b.x + b.width / 2;
    g.append(r, text({ x: mid, y: b.y - 6, 'text-anchor': 'middle', class: 'iq-val' }, b.value));
    if (b.day) g.append(text({ x: mid, y: h + 16, 'text-anchor': 'middle', class: 'iq-tick' }, b.day));
  }
  chart.append(g);
  root.replaceChildren(chart, note(trendNote(days.map((d) => ({ date: d.date, percent: d.percent })))));
}

export function renderTimeSaved(root: Element, t: InsightsBody['time_saved']): void {
  root.replaceChildren(
    ...timeSavedStats(t).map((s) => {
      const box = el('div', 'iq-stat');
      box.append(el('span', 'iq-meta', s.label), el('span', 'iq-big', s.value), el('span', 'iq-task-detail', s.note));
      return box;
    }),
  );
}

export function renderFlaky(root: Element, rows: FlakyTest[]): void {
  if (rows.length === 0) {
    root.replaceChildren(note('No flaky tests. Every test gave the same result each run.'));
    return;
  }
  const table = el('table', 'iq-table');
  const head = el('tr');
  for (const h of ['Test', 'Pass rate', 'Runs', 'State']) head.append(el('th', undefined, h));
  table.append(el('thead'), el('tbody'));
  table.tHead!.append(head);
  for (const f of rows) {
    const tr = el('tr');
    const name = el('td');
    const n = flakyName(f);
    name.append(el('span', 'iq-task-title', n.title));
    if (n.id) name.append(el('span', 'iq-meta', n.id));
    const state = el('td');
    state.append(el('span', `iq-chip iq-${f.quarantined ? 'wait' : 'info'}`, f.quarantined ? 'Quarantined' : 'Watching'), el('span', 'iq-task-detail', flakyNote(f)));
    tr.append(name, el('td', 'iq-num', `${f.pass_rate}%`), el('td', 'iq-num', String(f.runs)), state);
    table.tBodies[0]!.append(tr);
  }
  root.replaceChildren(table);
}

export function renderInsights(root: ParentNode, body: InsightsBody): void {
  const pick = (id: string) => root.querySelector(`[data-slot="${id}"]`);
  const coverage = pick('coverage');
  const saved = pick('time-saved');
  const flaky = pick('flaky');
  if (coverage) renderCoverage(coverage, body.coverage);
  if (saved) renderTimeSaved(saved, body.time_saved);
  if (flaky) renderFlaky(flaky, body.flaky);
}

/** Shows the page's empty state, with the reason when the API failed. */
export function showEmpty(root: ParentNode, message?: string): void {
  root.querySelector('[data-slot="content"]')?.setAttribute('hidden', '');
  const empty = root.querySelector('[data-slot="empty"]');
  empty?.removeAttribute('hidden');
  const why = root.querySelector('[data-slot="why"]');
  if (why && message) why.textContent = message;
}
