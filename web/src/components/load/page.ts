// Browser script for the load page: fetches /api/v1/load and draws each run. Text goes in with textContent only,
// and the charts are SVG built with createElementNS, so nothing from the API is parsed as markup and the CSP holds.
import { getJson } from '../../lib/api.ts';
import { fmtCount, fmtMs, fmtRate, latencyBars, p95Trend, runLabel, runTone, type LoadRun } from './model.ts';

const SVG = 'http://www.w3.org/2000/svg';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function svg(tag: string, attrs: Record<string, string | number>, cls?: string): SVGElement {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (cls) e.setAttribute('class', cls);
  return e;
}

function chip(tone: string, text: string): HTMLElement {
  return el('span', `chip t-${tone}`, text);
}

function kpi(label: string, value: string, note?: string): HTMLElement {
  const box = el('div', 'kpi');
  box.append(el('span', 'kpi-label', label), el('strong', 'kpi-value', value));
  if (note) box.append(el('span', 'kpi-note', note));
  return box;
}

function barChart(run: LoadRun): Element {
  const c = latencyBars(run.latency, run.limits.p95_ms, 520, 160);
  const label = `Latency for ${run.id}: ${c.bars.map((b) => `${b.label} ${fmtMs(b.value)}`).join(', ')}${run.limits.p95_ms !== undefined ? `. p95 limit ${fmtMs(run.limits.p95_ms)}` : ''}.`;
  const top = 34;
  const bottom = 22;
  const h = c.height + top + bottom;
  const root = svg('svg', { viewBox: `0 0 ${c.width} ${h}`, width: c.width, height: h, role: 'img', 'aria-label': label }, 'chart');
  const g = svg('g', { transform: `translate(0 ${top})` });
  g.append(svg('line', { x1: 0, x2: c.width, y1: c.height, y2: c.height }, 'axis'));
  for (const b of c.bars) {
    g.append(svg('rect', { x: b.x, y: b.y, width: b.w, height: Math.max(b.h, 1), rx: 3 }, b.over ? 'bar over' : 'bar'));
    const v = svg('text', { x: b.x + b.w / 2, y: b.y - 6, 'text-anchor': 'middle' }, 'val');
    v.textContent = fmtMs(b.value);
    const l = svg('text', { x: b.x + b.w / 2, y: c.height + 16, 'text-anchor': 'middle' }, 'lbl');
    l.textContent = b.label;
    g.append(v, l);
  }
  if (c.limitY !== undefined) {
    g.append(svg('line', { x1: 0, x2: c.width, y1: c.limitY, y2: c.limitY }, 'limit'));
    // The legend sits above the plot, so it never runs into a bar or its value.
    g.append(svg('line', { x1: 0, x2: 18, y1: -top + 8, y2: -top + 8 }, 'limit'));
    const t = svg('text', { x: 24, y: -top + 12 }, 'limit-lbl');
    t.textContent = `p95 limit ${fmtMs(run.limits.p95_ms)}`;
    g.append(t);
  }
  root.append(g);
  return root;
}

const text = (attrs: Record<string, string | number>, cls: string, words: string): SVGElement => {
  const t = svg('text', attrs, cls);
  t.textContent = words;
  return t;
};

/**
 * The p95 line: a 0 and top scale on the left, each run's id under the axis, the limit named at its end. A value
 * over the limit sits above its dot and one under it sits below, so neither crosses the limit line.
 */
function trendCard(runs: LoadRun[]): HTMLElement | undefined {
  const t = p95Trend(runs, 640, 120);
  if (!t) return undefined;
  const card = el('section', 'card trend');
  card.append(el('h2', undefined, 'p95 latency across runs'));
  const m = { left: 56, right: 96, top: 24, bottom: 28 };
  const limit = [...runs].reverse().find((r) => r.limits.p95_ms !== undefined)?.limits.p95_ms;
  const label = `p95 latency, oldest to newest: ${t.dots.map((d) => `${d.id} ${fmtMs(d.value)}`).join(', ')}.${limit !== undefined ? ` Limit ${fmtMs(limit)}.` : ''}`;
  const w = t.width + m.left + m.right;
  const h = t.height + m.top + m.bottom;
  const root = svg('svg', { viewBox: `0 0 ${w} ${h}`, width: w, height: h, role: 'img', 'aria-label': label }, 'chart');
  const g = svg('g', { transform: `translate(${m.left} ${m.top})` });
  g.append(
    svg('line', { x1: 0, x2: t.width, y1: 0, y2: 0 }, 'grid'),
    svg('line', { x1: 0, x2: t.width, y1: t.height, y2: t.height }, 'axis'),
    text({ x: -10, y: 4, 'text-anchor': 'end' }, 'lbl', fmtMs(t.top)),
    text({ x: -10, y: t.height + 4, 'text-anchor': 'end' }, 'lbl', '0 ms'),
  );
  if (t.limitY !== undefined && limit !== undefined) {
    g.append(svg('line', { x1: 0, x2: t.width, y1: t.limitY, y2: t.limitY }, 'limit'));
    g.append(text({ x: t.width + 10, y: t.limitY + 4 }, 'limit-lbl', `limit ${fmtMs(limit)}`));
  }
  g.append(svg('polyline', { points: t.points, fill: 'none' }, 'line'));
  t.dots.forEach((d, i) => {
    const anchor = t.dots.length > 1 && i === 0 ? 'start' : i === t.dots.length - 1 ? 'end' : 'middle';
    const dot = svg('circle', { cx: d.x, cy: d.y, r: 4 }, d.over ? 'dot over' : 'dot');
    const tip = svg('title', {});
    tip.textContent = `${d.id}: ${fmtMs(d.value)}`;
    dot.append(tip);
    g.append(dot, text({ x: d.x, y: d.over || d.y + 18 > t.height - 6 ? d.y - 10 : d.y + 18, 'text-anchor': anchor }, d.over ? 'val over' : 'val', fmtMs(d.value)), text({ x: d.x, y: t.height + 18, 'text-anchor': anchor }, 'lbl', d.id));
  });
  root.append(g);
  card.append(root);
  return card;
}

function runCard(run: LoadRun): HTMLElement {
  const card = el('section', 'card run');
  const head = el('header', 'run-head');
  const title = el('div', 'run-title');
  title.append(el('h2', undefined, run.id), el('time', 'muted', new Date(run.at).toLocaleString()));
  title.lastElementChild?.setAttribute('datetime', run.at);
  head.append(title, chip(runTone(run), runLabel(run)));
  card.append(head);

  const kpis = el('div', 'kpis');
  kpis.append(
    kpi('Requests', fmtCount(run.requests), run.rps !== undefined ? `${run.rps.toFixed(1)} per second` : undefined),
    kpi('p95 latency', fmtMs(run.latency.p95), run.limits.p95_ms !== undefined ? `limit ${fmtMs(run.limits.p95_ms)}` : undefined),
    kpi('Error rate', fmtRate(run.error_rate), run.limits.error_rate !== undefined ? `limit ${fmtRate(run.limits.error_rate)}` : undefined),
  );
  card.append(kpis);
  if (Object.keys(run.latency).length) card.append(barChart(run));

  if (run.thresholds.length) {
    const table = el('table', 'thresholds');
    const cap = el('caption', undefined, 'Thresholds');
    const hr = el('tr');
    hr.append(el('th', undefined, 'Metric'), el('th', undefined, 'Limit'), el('th', undefined, 'Result'));
    const thead = el('thead');
    thead.append(hr);
    const body = el('tbody');
    for (const t of run.thresholds) {
      const tr = el('tr');
      const res = el('td');
      res.append(chip(t.ok ? 'ok' : 'bad', t.ok ? 'pass' : 'fail'));
      tr.append(el('td', 'mono', t.metric), el('td', 'mono', t.expr), res);
      body.append(tr);
    }
    table.append(cap, thead, body);
    card.append(table);
  }

  if (run.findings.length) {
    const list = el('ul', 'findings');
    for (const f of run.findings) {
      const li = el('li');
      li.append(chip(f.severity === 'critical' ? 'bad' : 'warn', f.severity), el('span', undefined, f.title));
      if (f.detail) li.append(el('p', 'muted', f.detail));
      list.append(li);
    }
    card.append(list);
  }
  return card;
}

async function main(): Promise<void> {
  const root = document.querySelector<HTMLElement>('[data-load]');
  if (!root) return;
  const status = root.querySelector<HTMLElement>('[data-status]');
  const empty = root.querySelector<HTMLElement>('[data-empty]');
  const list = root.querySelector<HTMLElement>('[data-runs]');
  const res = await getJson<{ runs: LoadRun[] }>('load');
  if (!res.ok) {
    if (status) status.textContent = `Could not load results. ${res.message}`;
    root.dataset.state = 'error';
    return;
  }
  status?.remove();
  if (res.data.runs.length === 0) {
    empty?.removeAttribute('hidden');
    return;
  }
  const trend = trendCard(res.data.runs);
  if (trend) list?.append(trend);
  for (const r of res.data.runs) list?.append(runCard(r));
  root.dataset.state = 'ready';
}

void main();
