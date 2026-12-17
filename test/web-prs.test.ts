// Pull requests page (ticket B05): /api/v1/prs gives every verdict an outcome, a risk label and a checklist rebuilt
// from its run, the page model turns rows into badges and lines, and it polls only while a checklist is pending.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { VerdictV1 } from '../src/contracts/index.ts';
import { routeApi } from '../src/dashboard/api/index.ts';
import type { PrRow as ApiRow } from '../src/dashboard/api/routes/prs.ts';
import { createStore, seedDemo } from '../src/dashboard/index.ts';
import { FILTERS, LIVE_MS, loadPrs, nextPoll, prView, type PrRow } from '../web/src/components/prs/model.ts';

const demoRoot = mkdtempSync(join(tmpdir(), 'kaas-b05-demo-'));
seedDemo(demoRoot);
const demo = createStore(demoRoot);
const emptyStore = createStore(mkdtempSync(join(tmpdir(), 'kaas-b05-empty-')));

const prs = async (store = demo, q = '') => {
  const r = await routeApi(store, 'GET', `/api/v1/prs${q}`);
  return { status: r.status, rows: (r.body as { prs: ApiRow[] }).prs, body: r.body };
};

test('the route lists every demo verdict with an outcome, a risk and a checklist', async () => {
  const { status, rows } = await prs();
  assert.equal(status, 200);
  assert.equal(rows.length, demo.verdicts().length);
  assert.ok(rows.length > 0);
  for (const r of rows) {
    assert.ok(['fully-verified', 'partially-verified', 'bugs-found', 'cant-verify'].includes(r.outcome), r.outcome);
    assert.ok(['low', 'medium', 'high'].includes(r.risk as string), `demo PR ${r.number} has a computed risk, not ${r.risk}`);
    assert.ok(Array.isArray(r.checklist));
  }
  const failing = rows.find((r) => r.verdict === 'fail')!;
  assert.equal(failing.outcome, 'bugs-found');
  assert.equal(failing.risk, 'high', 'a checkout payment change is high risk');
  assert.ok(new Set(rows.map((r) => r.risk)).size >= 2, 'the demo shows more than one risk level');
  const skipped = rows.find((r) => r.verdict === 'skipped')!;
  assert.deepEqual(skipped.checklist, []);
  assert.equal(skipped.live, false);
});

test('a run still in progress makes the checklist live with pending lines', async () => {
  const { rows } = await prs();
  const live = rows.filter((r) => r.live);
  assert.ok(live.length > 0, 'the demo has a PR whose run is still going');
  for (const r of live) assert.ok(r.checklist.some((i) => i.status === 'pending'));
  for (const r of rows.filter((x) => !x.live)) assert.ok(r.verdict === 'skipped' || r.checklist.every((i) => i.status !== 'pending'), `#${r.number}`);
});

test('?outcome= filters, and an unknown outcome is a 400', async () => {
  const { rows } = await prs(demo, '?outcome=bugs-found');
  assert.ok(rows.length > 0);
  assert.ok(rows.every((r) => r.outcome === 'bugs-found'));
  const bad = await prs(demo, '?outcome=nope');
  assert.equal(bad.status, 400);
});

test('an empty workspace answers an empty list', async () => {
  const { status, rows } = await prs(emptyStore);
  assert.equal(status, 200);
  assert.deepEqual(rows, []);
});

test('a stored outcome and risk win over the derived ones, and the checklist follows the run', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kaas-b05-own-'));
  seedDemo(root);
  const store = createStore(root);
  const runId = store.runs().find((r) => r.cases.some((c) => c.status === 'failed'))!.id;
  const run = store.run(runId)!;
  const failed = run.cases.find((c) => c.status === 'failed')!.test_id;
  const flow = store.tests().find((t) => t.id === failed)!.flow;
  const v: VerdictV1 = {
    schema: 'verdict.v1',
    run_id: runId,
    pr: { repo: 'acme/shop', number: 9001, head_sha: 'abcdef1234567', base_sha: '1234567abcdef' },
    verdict: 'fail',
    affected_flows: [flow],
    reasons: [{ flow, test_id: failed, message: 'It broke.' }],
    evidence_refs: [],
    for_agent: { summary: 'It broke.', repro_steps: [], failing_tests: [failed] },
    outcome: 'bugs-found',
    risk: 'high',
  };
  const dir = join(root, '.kaas-qa', 'verdicts');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'pr-9001.json'), JSON.stringify(v));
  const row = (await prs(createStore(root))).rows.find((r) => r.number === 9001);
  assert.ok(row, 'the written verdict is listed');
  assert.equal(row.risk, 'high');
  assert.equal(row.outcome, 'bugs-found');
  assert.equal(row.summary, 'It broke.');
  assert.ok(row.checklist.some((i) => i.test_id === failed && i.status === 'failed'));
});

const row = (over: Partial<PrRow> = {}): PrRow => ({
  repo: 'acme/shop',
  number: 42,
  head_sha: '0123456789abcdef',
  verdict: 'unverified',
  outcome: 'partially-verified',
  risk: 'medium',
  live: true,
  run_id: 'run-1',
  summary: 'Some flows went untested.',
  affected_flows: ['checkout', 'login'],
  checklist: [
    { flow: 'checkout', test_id: 'checkout-card', status: 'passed' },
    { flow: 'login', test_id: 'login-email', status: 'pending' },
    { flow: 'search', test_id: 'search-products', status: 'failed' },
  ],
  ...over,
});

test('the page model gives each outcome its badge and each risk its qa:risk label', () => {
  const v = prView(row());
  assert.equal(v.title, '#42');
  assert.equal(v.sha, '0123456');
  assert.deepEqual(v.outcome, { label: 'Partially verified', tone: 'warn' });
  assert.deepEqual(v.risk, { label: 'qa:risk:medium', tone: 'warn' });
  assert.equal(v.progress, '2 of 3 checked');
  assert.deepEqual(
    v.lines.map((l) => [l.flow, l.word, l.tone]),
    [
      ['checkout', 'passed', 'ok'],
      ['login', 'pending', 'info'],
      ['search', 'failed', 'bad'],
    ],
  );
  assert.deepEqual(prView(row({ outcome: 'bugs-found', risk: 'high' })).outcome, { label: 'Bugs found', tone: 'bad' });
  assert.deepEqual(prView(row({ outcome: 'fully-verified' })).outcome.tone, 'ok');
  assert.deepEqual(prView(row({ outcome: 'cant-verify' })).outcome.label, "Can't verify");
  assert.deepEqual(prView(row({ risk: 'high' })).risk, { label: 'qa:risk:high', tone: 'bad' });
  assert.equal(prView(row({ checklist: [], affected_flows: [] })).progress, 'No flows affected');
  assert.equal(prView(row({ checklist: [], affected_flows: ['returns'] })).progress, 'No test covers the affected flow yet');
  assert.equal(prView(row({ checklist: [] })).progress, 'No test covers the 2 affected flows yet');
  assert.equal(prView(row({ risk: null })).risk, null, 'a verdict with no risk shows no label');
  assert.deepEqual(prView(row({ outcome: 'later' as never })).outcome, { label: 'Unknown', tone: 'mute' });
  assert.deepEqual(
    FILTERS.map((f) => f.value),
    ['', 'fully-verified', 'partially-verified', 'bugs-found', 'cant-verify'],
  );
});

test('the page polls while a checklist is live and stops once every one is settled', () => {
  assert.equal(nextPoll([row()]), LIVE_MS);
  assert.equal(nextPoll([row({ live: false })]), undefined);
  assert.equal(nextPoll([]), undefined);
});

test('loadPrs asks /api/v1/prs with the filter and turns empty and failure into states', async () => {
  const seen: string[] = [];
  const answer = (body: unknown, status = 200) =>
    (async (u: string) => (seen.push(u), new Response(JSON.stringify(body), { status }))) as unknown as typeof fetch;
  const list = await loadPrs('bugs-found', answer({ prs: [row()] }));
  assert.equal(seen[0], '/api/v1/prs?outcome=bugs-found');
  assert.equal(list.state, 'list');
  assert.ok(list.state === 'list' && list.poll === LIVE_MS && list.rows[0]?.title === '#42');
  const settled = await loadPrs('', answer({ prs: [row({ live: false })] }));
  assert.equal(seen[1], '/api/v1/prs');
  assert.ok(settled.state === 'list' && settled.poll === undefined);
  assert.deepEqual(await loadPrs('', answer({ prs: [] })), { state: 'empty' });
  assert.deepEqual(await loadPrs('', answer({ error: 'no' }, 500)), { state: 'error', message: 'We could not load this page. Try again in a minute.' });
});

test('the page renders from the API in the browser, with no inline markup from data', () => {
  const page = readFileSync('web/src/pages/prs/index.astro', 'utf8');
  assert.match(page, /export const nav = \{ label: 'Pull requests', order: 50, icon: 'branch' \}/);
  assert.match(page, /<PrList \/>/);
  const list = readFileSync('web/src/components/prs/PrList.astro', 'utf8');
  assert.match(list, /<script src="\.\/prs\.ts"><\/script>/);
  const script = readFileSync('web/src/components/prs/prs.ts', 'utf8');
  assert.doesNotMatch(script, /innerHTML|outerHTML|insertAdjacentHTML/, 'data goes in through textContent only');
  assert.match(script, /loadPrs\(/);
  assert.match(script, /setTimeout\(refresh, r\.poll\)/);
});
