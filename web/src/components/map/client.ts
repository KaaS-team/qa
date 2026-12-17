/**
 * The app map in the browser: fetches /api/v1/map, draws the graph, lists flows and pages with their coverage, and
 * follows the URL hash (`#page=<id>`, `#flow=<id>`) so every focus is a link and Back works. DOM is built with
 * createElement and textContent only: map data never becomes markup.
 */
import { getJson } from '../../lib/api.ts';
import { COVERAGE, NODE, STATUS, hashFor, highlighted, layout, neighbours, parseHash, ratio, type AppMap, type Focus, type MapBody, type MapTest, type Tone } from './model.ts';

const SVG = 'http://www.w3.org/2000/svg';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function svg(tag: string, attrs: Record<string, string | number>): SVGElement {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

function chip(label: string, tone: Tone): HTMLSpanElement {
  return el('span', `mchip t-${tone}`, label);
}

function link(text: string, hash: string, cls = 'mlink'): HTMLAnchorElement {
  const a = el('a', cls, text);
  a.href = hash;
  return a;
}

function short(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function drawGraph(root: SVGSVGElement, map: AppMap, focus: Focus): void {
  const lay = layout(map.pages, map.edges);
  const lit = highlighted(map, focus);
  root.replaceChildren();
  root.setAttribute('viewBox', `0 0 ${Math.max(lay.width, 1)} ${Math.max(lay.height, 1)}`);
  root.setAttribute('width', String(lay.width));
  root.setAttribute('height', String(lay.height));
  const defs = svg('defs', {});
  const marker = svg('marker', { id: 'map-arrow', viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 8, markerHeight: 8, orient: 'auto-start-reverse' });
  marker.append(svg('path', { d: 'M0 0 8 4 0 8z', class: 'arrow' }));
  defs.append(marker);
  root.append(defs);

  for (const e of lay.edges) {
    const on = lit.size > 0 && lit.has(e.from) && lit.has(e.to);
    const p = svg('path', { d: e.d, class: `edge${on ? ' on' : ''}${lit.size && !on ? ' dim' : ''}`, 'marker-end': 'url(#map-arrow)' });
    const t = svg('title', {});
    t.textContent = e.action;
    p.append(t);
    root.append(p);
  }
  const pages = new Map(map.pages.map((p) => [p.id, p]));
  for (const n of lay.nodes) {
    const page = pages.get(n.id);
    if (!page) continue;
    const a = svg('a', { href: hashFor('page', page.id), class: `node c-${page.coverage}${lit.has(page.id) ? ' on' : ''}${lit.size && !lit.has(page.id) ? ' dim' : ''}` });
    a.setAttribute('aria-label', `${page.title}, ${page.path}: ${COVERAGE[page.coverage].label}, ${page.tests.length} tests`);
    a.append(svg('rect', { x: n.x, y: n.y, width: NODE.w, height: NODE.h, rx: 8, class: 'box' }));
    a.append(svg('rect', { x: n.x, y: n.y + 8, width: 4, height: NODE.h - 16, rx: 2, class: 'bar' }));
    const title = svg('text', { x: n.x + 14, y: n.y + 21, class: 'name' });
    title.textContent = short(page.title, 22) + (page.requires_login ? ' · login' : '');
    const sub = svg('text', { x: n.x + 14, y: n.y + 39, class: 'path' });
    sub.textContent = `${short(page.path, 16)} · ${page.tests.length} test${page.tests.length === 1 ? '' : 's'}`;
    a.append(title, sub);
    root.append(a);
  }
}

function testList(tests: MapTest[]): HTMLElement {
  if (tests.length === 0) return el('p', 'mnone', 'No test covers this yet. Write one in qa/ with this flow, or run kaas-qa explore to draft one.');
  const ul = el('ul', 'mtests');
  for (const t of tests) {
    const li = el('li');
    li.append(chip(STATUS[t.status].label, STATUS[t.status].tone), el('span', 'mtitle', t.title), el('code', 'mid', t.id));
    if (t.run_id) li.append(el('span', 'mrun', t.run_id));
    ul.append(li);
  }
  return ul;
}

function drawDetail(box: HTMLElement, map: AppMap, focus: Focus): void {
  box.replaceChildren();
  const page = focus?.kind === 'page' ? map.pages.find((p) => p.id === focus.id) : undefined;
  const flow = focus?.kind === 'flow' ? map.flows.find((f) => f.id === focus.id) : undefined;
  if (!page && !flow) {
    box.append(el('h2', 'mh', 'Select a page or a flow'), el('p', 'mnone', 'Each box is a page the explorer found. Arrows are the links between them. Its colour is its coverage.'));
    const legend = el('ul', 'mlegend');
    for (const c of Object.values(COVERAGE)) {
      const li = el('li');
      li.append(chip(c.label, c.tone));
      legend.append(li);
    }
    box.append(legend);
    return;
  }
  if (page) {
    const head = el('div', 'mhead');
    head.append(el('h2', 'mh', page.title), chip(COVERAGE[page.coverage].label, COVERAGE[page.coverage].tone));
    box.append(head, el('code', 'mpath', page.path));
    const facts = el('dl', 'mfacts');
    const fact = (k: string, v: Node | string) => {
      const dd = el('dd');
      dd.append(v);
      facts.append(el('dt', '', k), dd);
    };
    fact('Login', page.requires_login ? 'Required' : 'Not required');
    if (page.logins.length) fact('Sign-in page for', page.logins.join(', '));
    const flows = el('span', 'mlinks');
    for (const id of page.flows) flows.append(link(map.flows.find((f) => f.id === id)?.name ?? id, hashFor('flow', id)));
    fact('Flows', page.flows.length ? flows : 'None');
    box.append(facts);
    const near = neighbours(map, page.id);
    const name = (id: string) => map.pages.find((p) => p.id === id)?.title ?? id;
    if (near.out.length || near.in.length) {
      box.append(el('h3', 'msub', 'Links'));
      const ul = el('ul', 'mnear');
      for (const e of near.out) {
        const li = el('li');
        li.append(el('span', 'mdir', 'To'), link(name(e.to), hashFor('page', e.to)), el('span', 'mact', e.action));
        ul.append(li);
      }
      for (const e of near.in) {
        const li = el('li');
        li.append(el('span', 'mdir', 'From'), link(name(e.from), hashFor('page', e.from)), el('span', 'mact', e.action));
        ul.append(li);
      }
      box.append(ul);
    }
    box.append(el('h3', 'msub', `Tests (${page.tests.length})`), testList(page.tests));
    return;
  }
  if (flow) {
    const head = el('div', 'mhead');
    head.append(el('h2', 'mh', flow.name), chip(COVERAGE[flow.coverage].label, COVERAGE[flow.coverage].tone));
    box.append(head, el('code', 'mpath', flow.id));
    box.append(el('h3', 'msub', `Pages (${flow.pages.length})`));
    const ul = el('ul', 'mnear');
    for (const id of flow.pages) {
      const li = el('li');
      li.append(link(map.pages.find((p) => p.id === id)?.title ?? id, hashFor('page', id)));
      ul.append(li);
    }
    box.append(ul, el('h3', 'msub', `Tests (${flow.tests.length})`), testList(flow.tests));
  }
}

function drawFlows(box: HTMLElement, map: AppMap, focus: Focus): void {
  box.replaceChildren();
  if (map.flows.length === 0) {
    box.append(el('p', 'mnone', 'The explorer found no flows.'));
    return;
  }
  for (const f of map.flows) {
    const li = el('li', focus?.kind === 'flow' && focus.id === f.id ? 'on' : '');
    const a = link(f.name, hashFor('flow', f.id), 'mrow');
    a.append(el('span', 'mcount', `${f.pages.length} page${f.pages.length === 1 ? '' : 's'}, ${f.tests.length} test${f.tests.length === 1 ? '' : 's'}`), chip(COVERAGE[f.coverage].label, COVERAGE[f.coverage].tone));
    if (focus?.kind === 'flow' && focus.id === f.id) a.setAttribute('aria-current', 'true');
    li.append(a);
    box.append(li);
  }
}

function drawPages(body: HTMLElement, map: AppMap, focus: Focus): void {
  body.replaceChildren();
  for (const p of map.pages) {
    const tr = el('tr', focus?.kind === 'page' && focus.id === p.id ? 'on' : '');
    const name = el('td');
    name.append(link(p.title, hashFor('page', p.id)));
    const cov = el('td');
    cov.append(chip(COVERAGE[p.coverage].label, COVERAGE[p.coverage].tone));
    const path = el('td');
    path.append(el('code', '', p.path));
    tr.append(name, path, el('td', 'num', String(p.flows.length)), el('td', 'num', String(p.tests.length)), cov);
    body.append(tr);
  }
}

function drawSummary(box: HTMLElement, map: AppMap): void {
  const s = map.summary;
  box.replaceChildren();
  const tile = (label: string, value: string, note: string) => {
    const d = el('div', 'kpi');
    d.append(el('span', 'kl', label), el('strong', 'kv', value), el('span', 'kn', note));
    box.append(d);
  };
  tile('Pages covered', ratio(s.pages_covered, s.pages), 'pages with at least one test');
  tile('Flows covered', ratio(s.flows_covered, s.flows), 'flows with at least one test');
  tile('Tests', String(s.tests), s.tests_unmapped ? `${s.tests_unmapped} not on the map` : 'all on the map');
}

function show(root: HTMLElement, state: 'loading' | 'empty' | 'error' | 'ready'): void {
  for (const part of root.querySelectorAll<HTMLElement>('[data-state]')) part.hidden = part.dataset.state !== state;
}

async function start(root: HTMLElement): Promise<void> {
  const res = await getJson<MapBody>('map');
  if (!res.ok) {
    const msg = root.querySelector<HTMLElement>('[data-error]');
    if (msg) msg.textContent = res.message;
    show(root, 'error');
    return;
  }
  const map = res.data.map;
  if (!map || map.pages.length === 0) return show(root, 'empty');
  const q = <T extends Element>(sel: string) => root.querySelector<T>(sel) as T;
  const meta = q<HTMLElement>('[data-meta]');
  meta.textContent = `${map.app}, explored ${new Date(map.generated_at).toLocaleString()}`;
  drawSummary(q('[data-summary]'), map);
  const unmapped = q<HTMLElement>('[data-unmapped]');
  if (map.unmapped.length) {
    unmapped.hidden = false;
    q<HTMLElement>('[data-unmapped-list]').replaceChildren(testList(map.unmapped));
  }
  const render = () => {
    const focus = parseHash(location.hash);
    drawGraph(q('[data-graph]'), map, focus);
    drawDetail(q('[data-detail]'), map, focus);
    drawFlows(q('[data-flows]'), map, focus);
    drawPages(q('[data-pages]'), map, focus);
  };
  render();
  window.addEventListener('hashchange', render);
  show(root, 'ready');
}

const root = document.querySelector<HTMLElement>('[data-app-map]');
if (root) void start(root);
