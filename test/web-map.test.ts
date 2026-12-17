// The app map (ticket B06): GET /api/v1/map joins knowledge.v1, tests and runs into coverage per page and per flow,
// and the web page lays the graph out and navigates it by URL hash. Runs without Astro or a browser; web.yml builds it.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { KnowledgeV1, RunV1, TestV1 } from '../src/contracts/index.ts';
import { routeApi } from '../src/dashboard/api/index.ts';
import { buildMap, coverageOf } from '../src/dashboard/api/routes/map.ts';
import { createStore, seedDemo } from '../src/dashboard/index.ts';
import { NODE, hashFor, highlighted, layout, neighbours, parseHash, ratio, type AppMap } from '../web/src/components/map/model.ts';

const knowledge: KnowledgeV1 = {
  schema: 'knowledge.v1',
  app: 'shop',
  generated_at: '2026-12-01T10:00:00Z',
  routes: [
    { id: 'cart', path: '/cart', title: 'Cart' },
    { id: 'home', path: '/', title: 'Home' },
    { id: 'login', path: '/login', title: 'Sign in' },
    { id: 'pay', path: '/pay', title: 'Pay', requires_login: true },
    { id: 'help', path: '/help' },
  ],
  features: [
    { id: 'checkout', name: 'Checkout', routes: ['cart', 'pay', 'gone'] },
    { id: 'auth', name: 'Sign in', routes: ['login'] },
    { id: 'wishlist', name: 'Wishlist', routes: [] },
  ],
  logins: [{ id: 'l1', persona: 'shopper', route: 'login', secret_ref: 'QA_SECRET_REF_NAME' }],
  edges: [
    { from: 'home', to: 'cart', action: 'Open the cart' },
    { from: 'cart', to: 'pay', action: 'Check out' },
    { from: 'pay', to: 'home', action: 'Back to shop' },
    { from: 'home', to: 'nowhere', action: 'Broken link' },
  ],
};

const t = (id: string, flow: string): TestV1 => ({
  schema: 'test.v1',
  id,
  title: `Test ${id}`,
  flow,
  source: `qa/${id}.md`,
  preconditions: [],
  steps: [{ text: 'Do it' }],
  expectations: ['It works'],
  tags: [],
  data_refs: [],
});

const run = (id: string, started_at: string, cases: RunV1['cases']): RunV1 => ({
  schema: 'run.v1',
  id,
  trigger: 'manual',
  target_url: 'http://127.0.0.1:3000',
  commit: 'abcdef0',
  cache_mode: 'replay',
  started_at,
  cases,
});

const tests = [t('buy', 'checkout'), t('pay-card', 'Checkout'), t('sign-in', 'auth'), t('help-page', 'help'), t('stray', 'reports')];
const runs = [
  run('run-2', '2026-12-02T10:00:00Z', [{ test_id: 'buy', status: 'failed' }]),
  run('run-1', '2026-12-01T10:00:00Z', [
    { test_id: 'buy', status: 'passed' },
    { test_id: 'sign-in', status: 'passed' },
  ]),
];

test('buildMap gives each page and flow its tests, the latest status of each test, and a coverage state', () => {
  const map = buildMap(knowledge, tests, runs);
  const page = (id: string) => map.pages.find((p) => p.id === id)!;
  const flow = (id: string) => map.flows.find((f) => f.id === id)!;

  // Flow match is by feature id or name, case blind; the newest run wins.
  assert.deepEqual(flow('checkout').tests.map((x) => [x.id, x.status, x.run_id]), [
    ['buy', 'failed', 'run-2'],
    ['pay-card', 'not-run', undefined],
  ]);
  assert.equal(flow('checkout').coverage, 'failing');
  assert.deepEqual(flow('checkout').pages, ['cart', 'pay'], 'a flow drops pages the graph does not hold');
  assert.equal(flow('auth').coverage, 'passing');
  assert.equal(flow('wishlist').coverage, 'untested');

  assert.deepEqual(page('cart').flows, ['checkout']);
  assert.equal(page('pay').coverage, 'failing');
  assert.equal(page('pay').requires_login, true);
  assert.equal(page('login').coverage, 'passing');
  assert.deepEqual(page('login').logins, ['shopper']);
  assert.equal(page('home').coverage, 'untested');
  // A test whose flow names a route id covers that page directly.
  assert.deepEqual(page('help').tests.map((x) => x.id), ['help-page']);
  assert.equal(page('help').coverage, 'unrun');
  assert.equal(page('help').title, '/help', 'a page with no title shows its path');

  assert.deepEqual(map.unmapped.map((x) => x.id), ['stray']);
  assert.deepEqual(map.edges.map((e) => `${e.from}>${e.to}`), ['home>cart', 'cart>pay', 'pay>home'], 'links to unknown pages are dropped');
  assert.deepEqual(map.summary, { pages: 5, pages_covered: 4, flows: 3, flows_covered: 2, tests: 5, tests_unmapped: 1 });
  assert.doesNotMatch(JSON.stringify(map), /QA_SECRET_REF_NAME/, 'the map carries personas, never secret refs');
});

test('coverage is failing over passing over not run, and untested with no tests', () => {
  const x = (status: 'passed' | 'failed' | 'error' | 'not-run') => ({ id: status, title: '', flow: '', status });
  assert.equal(coverageOf([]), 'untested');
  assert.equal(coverageOf([x('not-run')]), 'unrun');
  assert.equal(coverageOf([x('not-run'), x('passed')]), 'passing');
  assert.equal(coverageOf([x('passed'), x('error')]), 'failing');
});

test('GET /api/v1/map answers the demo workspace, and null before anything is explored', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kaas-map-'));
  seedDemo(root);
  const res = await routeApi(createStore(root), 'GET', '/api/v1/map');
  assert.equal(res.status, 200);
  const map = (res.body as { map: AppMap }).map;
  assert.equal(map.app, 'acme-shop');
  assert.ok(map.pages.length > 0 && map.flows.length > 0);
  assert.equal(map.summary.pages, map.pages.length);
  assert.ok(map.pages.some((p) => p.coverage !== 'untested'), 'some demo page is covered');
  assert.ok(map.pages.some((p) => p.coverage === 'untested'), 'some demo page is a gap');
  assert.doesNotMatch(JSON.stringify(res.body), /secret_ref|QA_SHOPPER_LOGIN/);
  // The demo is what the screenshots and the live demo show: a graph where only Home links anywhere draws as one
  // column of start pages. Every demo page sits one or more links from Home, so the map spreads into columns.
  const cols = new Map(layout(map.pages, map.edges).nodes.map((n) => [n.id, n.col]));
  assert.deepEqual([...cols].filter(([id, c]) => c === 0 && id !== 'home'), [], 'only Home starts the demo map');
  assert.ok(Math.max(...cols.values()) >= 2, 'the demo map is at least three columns deep');
  for (const e of map.edges) assert.ok(cols.get(e.to)! > cols.get(e.from)!, `${e.from} to ${e.to} points right, not into its own column`);
  // At 1440 the main column is 1440 - 232 (sidebar) - 64 (padding) wide, and the graph card takes all of it.
  assert.ok(layout(map.pages, map.edges).width <= 1440 - 232 - 64, 'the demo map shows whole at 1440, no column scrolled away');
  const css = readFileSync('web/src/components/map/MapView.astro', 'utf8');
  assert.match(css, /\.appmap \.mgrid \{\s*display: grid;\s*grid-template-columns: minmax\(0, 1fr\);/, 'the graph card spans the main column, not a side column');

  const empty = await routeApi(createStore(mkdtempSync(join(tmpdir(), 'kaas-map-empty-'))), 'GET', '/api/v1/map');
  assert.deepEqual(empty, { status: 200, body: { map: null } });
});

test('layout puts start pages left, each page one column right of its furthest link, home first', () => {
  const map = buildMap(knowledge, tests, runs);
  const lay = layout(map.pages, map.edges);
  const at = Object.fromEntries(lay.nodes.map((n) => [n.id, n]));
  assert.equal(lay.nodes[0]!.id, 'home');
  assert.deepEqual([at.home!.col, at.cart!.col, at.pay!.col], [0, 1, 2]);
  assert.equal(at.help!.col, 0, 'a page nothing links to starts a column');
  assert.equal(at.login!.col, 0);
  assert.deepEqual([at.help!.row, at.login!.row], [1, 2], 'rows keep path order');
  assert.equal(at.cart!.x, NODE.pad + NODE.w + NODE.colGap);
  assert.equal(lay.width, NODE.pad * 2 + 3 * NODE.w + 2 * NODE.colGap);
  for (const n of lay.nodes) {
    assert.ok(n.x + NODE.w <= lay.width && n.y + NODE.h <= lay.height, `${n.id} sits inside the drawing`);
  }
  const forward = lay.edges.find((e) => e.from === 'home')!;
  assert.match(forward.d, new RegExp(`^M${at.home!.x + NODE.w} `), 'a forward link leaves the right side');
  const back = lay.edges.find((e) => e.from === 'pay')!;
  assert.match(back.d, new RegExp(`^M${at.pay!.x + NODE.w / 2} ${at.pay!.y + NODE.h} `), 'a link back leaves the bottom');
});

test('layout places a cycle with no start page, and an empty graph', () => {
  const lay = layout(
    [
      { id: 'a', path: '/a' },
      { id: 'b', path: '/b' },
    ],
    [
      { from: 'a', to: 'b', action: 'x' },
      { from: 'b', to: 'a', action: 'y' },
      { from: 'a', to: 'a', action: 'self' },
    ],
  );
  assert.deepEqual(lay.nodes.map((n) => [n.id, n.col]), [
    ['a', 0],
    ['b', 1],
  ]);
  assert.equal(lay.edges.length, 2, 'a link to itself is not drawn');
  assert.deepEqual(layout([], []), { width: 0, height: 0, nodes: [], edges: [] });

  // a links to c directly and through b: c goes after b, so neither link runs inside a column.
  const skip = layout(
    [
      { id: 'a', path: '/' },
      { id: 'b', path: '/b' },
      { id: 'c', path: '/c' },
    ],
    [
      { from: 'a', to: 'c', action: 'x' },
      { from: 'a', to: 'b', action: 'y' },
      { from: 'b', to: 'c', action: 'z' },
    ],
  );
  assert.deepEqual(skip.nodes.map((n) => [n.id, n.col]), [['a', 0], ['b', 1], ['c', 2]], 'longest path, not nearest link');
});

test('the hash is the focus: page or flow, round trips, and lights the right pages', () => {
  const map = buildMap(knowledge, tests, runs);
  assert.deepEqual(parseHash(hashFor('page', 'a b/c')), { kind: 'page', id: 'a b/c' });
  assert.deepEqual(parseHash('#flow=checkout'), { kind: 'flow', id: 'checkout' });
  assert.equal(parseHash(''), undefined);
  assert.equal(parseHash('#run=1'), undefined);
  assert.equal(parseHash('#page=%E0%A4%A'), undefined, 'a bad escape focuses nothing');
  assert.deepEqual([...highlighted(map, { kind: 'flow', id: 'checkout' })], ['cart', 'pay']);
  assert.deepEqual([...highlighted(map, { kind: 'page', id: 'home' })], ['home']);
  assert.equal(highlighted(map, { kind: 'page', id: 'nope' }).size, 0);
  assert.equal(highlighted(map, undefined).size, 0);
  const near = neighbours(map, 'home');
  assert.deepEqual([near.out.map((e) => e.to), near.in.map((e) => e.from)], [['cart'], ['pay']]);
  assert.equal(ratio(3, 4), '3 of 4 (75%)');
  assert.equal(ratio(0, 0), 'none');
});

test('the map page reads /api/v1/map through getJson, from a script file, and never writes markup from data', () => {
  const page = readFileSync('web/src/pages/map/index.astro', 'utf8');
  assert.match(page, /export const nav = \{ label: 'App map', order: 60, icon: 'route' \}/);
  assert.match(page, /<MapView \/>/);
  const view = readFileSync('web/src/components/map/MapView.astro', 'utf8');
  assert.match(view, /<script src="\.\/client\.ts"><\/script>/);
  for (const s of ['loading', 'empty', 'error', 'ready']) assert.match(view, new RegExp(`data-state="${s}"`), `a ${s} state`);
  const client = readFileSync('web/src/components/map/client.ts', 'utf8');
  assert.match(client, /getJson<MapBody>\('map'\)/);
  assert.match(client, /addEventListener\('hashchange'/);
  assert.doesNotMatch(client, /innerHTML|outerHTML|insertAdjacentHTML|\.style\b|setAttribute\('style'/);
});

test('a link that skips a column runs along a row gap, never behind a page in the column it crosses', () => {
  const pages = ['a', 'b', 'x', 'c'].map((id) => ({ id, path: `/${id}` }));
  const edges = [
    { from: 'a', to: 'b', action: 'go' },
    { from: 'a', to: 'x', action: 'go' },
    { from: 'b', to: 'c', action: 'go' },
    { from: 'x', to: 'c', action: 'go' },
    { from: 'a', to: 'c', action: 'go' },
  ];
  const lay = layout(pages, edges);
  const skip = lay.edges.find((e) => e.from === 'a' && e.to === 'c')!;
  const run = /L[\d.]+ ([\d.]+)/.exec(skip.d);
  assert.ok(run, 'the skipping link has a straight run across the middle column');
  const y = Number(run[1]);
  for (const n of lay.nodes.filter((n) => n.col === 1)) assert.ok(y < n.y || y > n.y + NODE.h, `the run at y=${y} clears ${n.id}`);
});

