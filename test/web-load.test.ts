// Load page (ticket B10): /api/v1/load reads k6 summaries and load findings, and the page's view model formats
// numbers and lays out the latency chart against the p95 limit. No browser, no k6: summaries are written by hand.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { routeApi } from '../src/dashboard/api/index.ts';
import { readSummary } from '../src/dashboard/api/routes/load.ts';
import { createStore } from '../src/dashboard/index.ts';
import { writeFindings } from '../src/modes/index.ts';
import { fmtCount, fmtMs, fmtRate, latencyBars, niceTop, p95Trend, runLabel, runTone, type LoadRun } from '../web/src/components/load/model.ts';

/** k6 --summary-export shape: numbers on the metric, a boolean or {ok} per threshold. */
const slow = {
  metrics: {
    http_req_duration: { min: 12, med: 310, avg: 402.5, 'p(90)': 980, 'p(95)': 1250.5, max: 2100, thresholds: { 'p(95)<800': { ok: false } } },
    http_req_failed: { value: 0.002, passes: 2, fails: 998, thresholds: { 'rate<0.01': { ok: true } } },
    http_reqs: { count: 1000, rate: 16.6 },
  },
};
/** handleSummary shape: numbers under `values`. */
const fast = {
  metrics: {
    http_req_duration: { values: { med: 90, avg: 100, 'p(95)': 210 }, thresholds: { 'p(95)<800': true } },
    http_req_failed: { values: { rate: 0 }, thresholds: { 'rate<0.01': true } },
    http_reqs: { values: { count: 500, rate: 8.3 } },
  },
};

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), 'kaas-web-load-'));
  const put = (id: string, summary: unknown, when: number) => {
    const dir = join(root, '.kaas-qa', 'load', id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'summary.json'), JSON.stringify(summary));
    utimesSync(join(dir, 'summary.json'), when, when);
  };
  put('load-1', fast, 1_700_000_000);
  put('load-2', slow, 1_700_000_100);
  mkdirSync(join(root, '.kaas-qa', 'load', 'broken'), { recursive: true });
  writeFileSync(join(root, '.kaas-qa', 'load', 'broken', 'summary.json'), '{not json');
  writeFindings(root, [
    { schema: 'finding.v1', id: 'load-1', run_id: 'load-2', mode: 'load', kind: 'threshold', severity: 'major', title: 'http_req_duration broke the limit p(95)<800 under load', fingerprint: 'load:http_req_duration:p(95)<800', evidence_refs: ['.kaas-qa/load/load-2/summary.json'] },
    { schema: 'finding.v1', id: 'zap-1', run_id: 'load-2', mode: 'security', kind: 'zap-alert', severity: 'minor', title: 'Not a load finding', fingerprint: 'security:1', evidence_refs: [] },
  ]);
  return root;
}

test('readSummary takes latency, volume, error rate and limits from both k6 summary shapes', () => {
  const s = readSummary(slow);
  assert.deepEqual(s.latency, { min: 12, med: 310, avg: 402.5, p90: 980, p95: 1250.5, max: 2100 });
  assert.equal(s.requests, 1000);
  assert.equal(s.rps, 16.6);
  assert.equal(s.error_rate, 0.002);
  assert.deepEqual(s.limits, { p95_ms: 800, error_rate: 0.01 });
  assert.equal(s.passed, false);
  const f = readSummary(fast);
  assert.deepEqual(f.latency, { med: 90, avg: 100, p95: 210 });
  assert.equal(f.error_rate, 0);
  assert.equal(f.passed, true);
  assert.deepEqual(readSummary({}), { latency: {}, thresholds: [], limits: {}, passed: true });
});

test('/api/v1/load lists readable runs newest first, each with only its own load findings', async () => {
  const store = createStore(workspace());
  const res = await routeApi(store, 'GET', '/api/v1/load');
  assert.equal(res.status, 200);
  const runs = (res.body as { runs: LoadRun[] }).runs;
  assert.deepEqual(runs.map((r) => r.id), ['load-2', 'load-1'], 'newest first, the unreadable summary skipped');
  assert.equal(runs[0]!.at, new Date(1_700_000_100_000).toISOString());
  assert.deepEqual(runs[0]!.findings.map((f) => f.id), ['load-1']);
  assert.deepEqual(runs[1]!.findings, []);
  assert.deepEqual(runs[0]!.thresholds.map((t) => [t.metric, t.ok]), [['http_req_duration', false], ['http_req_failed', true]]);
});

test('/api/v1/load answers an empty list with no load directory, and /load/:id answers one run or 404', async () => {
  const empty = createStore(mkdtempSync(join(tmpdir(), 'kaas-web-load-empty-')));
  assert.deepEqual((await routeApi(empty, 'GET', '/api/v1/load')).body, { runs: [] });
  const store = createStore(workspace());
  const one = await routeApi(store, 'GET', '/api/v1/load/load-2');
  assert.equal(one.status, 200);
  assert.equal((one.body as { run: LoadRun }).run.latency.p95, 1250.5);
  assert.deepEqual((one.body as { run: LoadRun }).run.findings.map((f) => f.id), ['load-1']);
  for (const id of ['nope', 'broken', '..', '%2e%2e%2fsecrets']) assert.equal((await routeApi(store, 'GET', `/api/v1/load/${id}`)).status, 404, id);
});

test('numbers read the way a person says them', () => {
  assert.equal(fmtMs(412.6), '413 ms');
  assert.equal(fmtMs(1250.5), '1.25 s');
  assert.equal(fmtMs(0.5), '0.50 ms');
  assert.equal(fmtMs(undefined), 'n/a');
  assert.equal(fmtRate(0.0123), '1.23%');
  assert.equal(fmtRate(0), '0%');
  assert.equal(fmtCount(12345.4), '12,345');
  assert.equal(niceTop(1250.5), 2000);
  assert.equal(niceTop(210), 250);
  assert.equal(niceTop(0), 1);
});

test('the latency chart scales to the larger of the slowest figure and the limit, and marks bars over the limit', () => {
  const c = latencyBars({ med: 310, p95: 1250.5, max: 2100 }, 800, 300, 100);
  assert.equal(c.top, 2500);
  assert.deepEqual(c.bars.map((b) => [b.label, b.over]), [['median', false], ['p95', true], ['max', false]], 'the limit is on p95, so only the p95 bar is judged by it');
  assert.equal(c.limitY, 68, 'the limit line sits at 800 of 2500');
  for (const b of c.bars) {
    assert.equal(Math.round(b.y + b.h), 100, `${b.label} stands on the axis`);
    assert.ok(b.x >= 0 && b.x + b.w <= 300, `${b.label} fits the width`);
  }
  const under = latencyBars({ p95: 210 }, 800, 300, 100);
  assert.equal(under.top, 1000, 'the limit sets the scale when every figure is under it');
  assert.equal(under.bars[0]!.over, false);
  assert.equal(latencyBars({ p95: 210 }, undefined).limitY, undefined);
});

test('the p95 trend runs oldest to newest and needs two runs', () => {
  const run = (id: string, at: string, p95: number | undefined, limit?: number): LoadRun => ({
    id, at, latency: p95 === undefined ? {} : { p95 }, thresholds: [], limits: limit === undefined ? {} : { p95_ms: limit }, passed: true, findings: [],
  });
  const t = p95Trend([run('c', '2026-12-03', 900, 800), run('a', '2026-12-01', 200, 800), run('x', '2026-12-02', undefined), run('b', '2026-12-02', 400, 800)], 200, 100);
  assert.ok(t);
  assert.deepEqual(t.dots.map((d) => [d.id, d.over]), [['a', false], ['b', false], ['c', true]]);
  assert.equal(t.points, '0,80 100,60 200,10');
  assert.equal(t.limitY, 20);
  assert.equal(p95Trend([run('a', '2026-12-01', 200)]), undefined);
});

test('a run reads as failed, passed or unchecked from its thresholds', () => {
  assert.equal(runTone({ thresholds: [] }), 'mute');
  assert.equal(runLabel({ thresholds: [] }), 'No thresholds');
  assert.equal(runTone({ thresholds: [{ metric: 'm', expr: 'e', ok: true }] }), 'ok');
  assert.equal(runLabel({ thresholds: [{ metric: 'm', expr: 'e', ok: false }, { metric: 'n', expr: 'e', ok: false }] }), '2 thresholds failed');
});

test('the load page is a nav item that renders LoadView, whose script is a file that never writes markup', () => {
  const page = readFileSync('web/src/pages/load/index.astro', 'utf8');
  assert.match(page, /export const nav = \{ label: 'Load', order: 90, icon: 'gauge' \}/);
  assert.match(page, /<LoadView \/>/);
  const view = readFileSync('web/src/components/load/LoadView.astro', 'utf8');
  assert.match(view, /<script src="\.\/page\.ts"><\/script>/);
  assert.match(view, /data-empty hidden/);
  const script = readFileSync('web/src/components/load/page.ts', 'utf8');
  assert.match(script, /getJson<\{ runs: LoadRun\[\] \}>\('load'\)/);
  assert.doesNotMatch(script, /innerHTML|outerHTML|insertAdjacentHTML|\.style\b|setAttribute\('style'/);
});

test('chart values carry a halo, so the limit line never runs through a number', () => {
  const css = readFileSync('web/src/components/load/LoadView.astro', 'utf8');
  assert.match(css, /\.chart \.val\) \{[^}]*paint-order: stroke;[^}]*stroke: var\(--ui-bg\);/);
});

