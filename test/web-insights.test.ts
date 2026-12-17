// Home and insights (ticket B07): the /api/v1/insights and /api/v1/insights/home routes, the pure view helpers the
// pages render with, and the page sources. Runs without Astro or a browser; web.yml builds the pages.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { RunV1, TestV1 } from '../src/contracts/index.ts';
import { routeApi } from '../src/dashboard/api/index.ts';
import { home, lastNight, taskCards } from '../src/dashboard/api/routes/insights-home.ts';
import { coverageOverTime, flakyTests, MANUAL_MS_PER_CASE, timeSaved } from '../src/dashboard/api/routes/insights.ts';
import { createStore, seedDemo } from '../src/dashboard/index.ts';
import type { Issue } from '../src/mcp/jobs.ts';
import {
  coverageBars,
  flakyName,
  formatDuration,
  isEmptyHome,
  isEmptyInsights,
  lastNightView,
  sparkPoints,
  timeSavedStats,
  trendNote,
  type HomeBody,
  type InsightsBody,
} from '../web/src/components/insights/view.ts';

type Status = RunV1['cases'][number]['status'];

function run(id: string, at: string, cases: Record<string, Status>, trigger: RunV1['trigger'] = 'manual', ms = 1000): RunV1 {
  return {
    schema: 'run.v1',
    id,
    trigger,
    target_url: 'http://app.test',
    commit: 'abcdef1',
    cache_mode: 'replay',
    started_at: at,
    ended_at: at,
    cases: Object.entries(cases).map(([test_id, status], i) => ({ test_id, status, duration_ms: ms, cache_hit: i === 0 })),
  };
}

const t = (id: string): TestV1 => ({ id, title: `Title ${id}`, flow: 'shop' }) as unknown as TestV1;
const none = () => false;

test('coverage over time is one point per UTC day, counting tests known by then', () => {
  const tests = [t('a'), t('b'), t('c'), t('d')];
  const runs = [
    run('r3', '2026-12-03T22:00:00Z', { a: 'passed', b: 'passed', c: 'failed', d: 'error' }),
    run('r2', '2026-12-02T01:00:00Z', { a: 'passed', b: 'queued' }),
    run('r1', '2026-12-01T23:00:00Z', { a: 'passed', b: 'failed', e: 'passed' }),
    run('r0', '2026-12-01T02:00:00Z', { a: 'running' }),
  ];
  assert.deepEqual(coverageOverTime(tests, runs), [
    { date: '2026-12-01', runs: 1, tests_run: 3, tests_total: 5, percent: 60, passed: 2, failed: 1 },
    { date: '2026-12-02', runs: 1, tests_run: 1, tests_total: 5, percent: 20, passed: 1, failed: 0 },
    { date: '2026-12-03', runs: 1, tests_run: 4, tests_total: 5, percent: 80, passed: 2, failed: 2 },
  ]);
  assert.deepEqual(coverageOverTime([], []), []);
  assert.deepEqual(coverageOverTime([], [run('x', 'not a date', { a: 'passed' })]), []);
});

test('time saved counts finished cases at the manual rate, less machine time, and never goes negative', () => {
  const runs = [run('r1', '2026-12-01T00:00:00Z', { a: 'passed', b: 'failed', c: 'skipped', d: 'queued' }, 'manual', 60_000), run('r2', '2026-12-02T00:00:00Z', { a: 'error' }, 'manual', 10 * 60_000)];
  const s = timeSaved(runs);
  assert.equal(s.cases, 3);
  assert.equal(s.automated_ms, 2 * 60_000 + 10 * 60_000);
  assert.equal(s.saved_ms, 2 * (MANUAL_MS_PER_CASE - 60_000));
  assert.equal(s.cache_hits, 2);
  assert.equal(s.manual_ms_per_case, MANUAL_MS_PER_CASE);
  assert.match(s.assumption, /5 minutes/);
  assert.equal(timeSaved([]).saved_ms, 0);
});

test('flaky tests are quarantined ones and ones that changed outcome, quarantined first then lowest pass rate', () => {
  const runs = [
    run('r4', '2026-12-04T00:00:00Z', { a: 'passed', b: 'failed', c: 'passed', d: 'failed' }),
    run('r3', '2026-12-03T00:00:00Z', { a: 'failed', b: 'failed', c: 'passed', d: 'failed' }),
    run('r2', '2026-12-02T00:00:00Z', { a: 'passed', b: 'passed', c: 'passed', d: 'failed' }),
    run('r1', '2026-12-01T00:00:00Z', { a: 'passed', b: 'passed', c: 'passed', d: 'failed' }),
  ];
  const rows = flakyTests([t('a'), t('b'), t('c'), t('d')], runs, (id) => id === 'c');
  assert.deepEqual(
    rows.map((r) => [r.test_id, r.quarantined, r.pass_rate, r.flips, r.last_status]),
    [
      ['c', true, 100, 0, 'passed'],
      ['b', false, 50, 1, 'failed'],
      ['a', false, 75, 2, 'passed'],
    ],
  );
});

test('task cards point at what needs a person, and an empty workspace gets one card to start', () => {
  const tests = [t('a'), t('b'), t('new')];
  const runs = [run('r2', '2026-12-02T00:00:00Z', { a: 'failed', b: 'error' }), run('r1', '2026-12-01T00:00:00Z', { a: 'passed', b: 'passed' })];
  const issues: Issue[] = [
    { id: 'i1', title: 'Pay fails', status: 'open', summary: '', comments: [], created_at: '' },
    { id: 'i2', title: 'Old', status: 'fixed', summary: '', comments: [], created_at: '' },
  ];
  const risk = [
    { feature: 'f1', name: 'Returns', commits: 3, tests: 0, score: 3 },
    { feature: 'f2', name: 'Cart', commits: 9, tests: 2, score: 1 },
  ];
  const cards = taskCards(tests, runs, issues, risk, (id) => id === 'b');
  assert.deepEqual(
    cards.map((c) => [c.id, c.tone, c.title, c.href, c.count]),
    [
      ['failing', 'fail', 'Fix 2 failing tests', '/runs/r2/', 2],
      ['issues', 'wait', 'Triage 1 open issue', '/issues/', 1],
      ['flaky', 'wait', 'Steady 1 flaky test', '/insights/#flaky', 1],
      ['never-run', 'info', 'Run 1 new test', '/tests/', 1],
      ['gap', 'info', 'Cover 1 untested feature', '/map/', 1],
    ],
  );
  assert.equal(cards[0]!.detail, 'Title a, Title b');
  assert.match(cards[4]!.detail, /Returns, 3 changes/);
  assert.deepEqual(
    taskCards([], [], [], [], none).map((c) => [c.id, c.href]),
    [['start', '/apps/']],
  );
});

test('last night is the newest scheduled run with its failures, and null without one', () => {
  const runs = [
    run('pr', '2026-12-03T09:00:00Z', { a: 'failed' }, 'pr'),
    run('n2', '2026-12-03T02:00:00Z', { a: 'passed', b: 'failed', c: 'error' }, 'schedule'),
    run('n1', '2026-12-02T02:00:00Z', { a: 'passed' }, 'schedule'),
  ];
  const n = lastNight(runs);
  assert.equal(n?.id, 'n2');
  assert.deepEqual([n?.total, n?.passed, n?.failed, n?.failures], [3, 1, 2, ['b', 'c']]);
  assert.equal(lastNight([runs[0]!]), null);
  const h = home([], runs, [], [], none);
  assert.deepEqual(h.trend.map((p) => p.date), ['2026-12-02', '2026-12-03']);
});

test('the routes answer from the demo workspace under run.read', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kaas-insights-'));
  seedDemo(root);
  const store = createStore(root);
  const i = await routeApi(store, 'GET', '/api/v1/insights');
  assert.equal(i.status, 200);
  const body = i.body as InsightsBody;
  assert.ok(body.coverage.length > 0);
  assert.ok(body.time_saved.cases > 0 && body.time_saved.saved_ms > 0);
  assert.ok(body.flaky.some((f) => f.quarantined), 'the demo ledger quarantines a test');
  const h = await routeApi(store, 'GET', '/api/v1/insights/home');
  assert.equal(h.status, 200);
  const hb = h.body as HomeBody;
  assert.ok(hb.tasks.length > 0);
  assert.equal(hb.last_night?.id, 'run-0041');
  assert.doesNotMatch(JSON.stringify([i.body, h.body]), /secret|password|token/i);
  const empty = createStore(mkdtempSync(join(tmpdir(), 'kaas-insights-empty-')));
  assert.ok(isEmptyHome((await routeApi(empty, 'GET', '/api/v1/insights/home')).body as HomeBody));
  assert.ok(isEmptyInsights((await routeApi(empty, 'GET', '/api/v1/insights')).body as InsightsBody));
  const src = ['insights.ts', 'insights-home.ts'].map((f) => readFileSync(join('src/dashboard/api/routes', f), 'utf8'));
  for (const s of src) assert.match(s, /scope: 'run\.read'/);
});

test('view helpers: durations, sparkline, trend note, last night and bars', () => {
  assert.equal(formatDuration(10_000), 'under a minute');
  assert.equal(formatDuration(45 * 60_000), '45 min');
  assert.equal(formatDuration(120 * 60_000), '2 h');
  assert.equal(formatDuration(192 * 60_000), '3 h 12 min');

  assert.equal(sparkPoints([], 100, 50), '');
  assert.equal(sparkPoints([50], 100, 50), '2,25 98,25');
  assert.equal(sparkPoints([0, 100, 150], 100, 50), '2,48 50,2 98,2');

  assert.equal(trendNote([]), 'No finished runs yet.');
  assert.equal(trendNote([{ date: '2026-11-26', percent: 75 }]), '75% of tests ran on 26 Nov.');
  assert.equal(trendNote([{ date: 'a', percent: 50 }, { date: 'b', percent: 75 }]), 'Up 25 points to 75% over 2 days.');
  assert.equal(trendNote([{ date: 'a', percent: 75 }, { date: 'b', percent: 74 }]), 'Down 1 point to 74% over 2 days.');
  assert.equal(trendNote([{ date: 'a', percent: 75 }, { date: 'b', percent: 75 }]), 'Steady at 75% over 2 days.');

  const base = { id: 'run 1', started_at: '2026-12-01T02:00:00Z', ended_at: null, total: 5, passed: 1, failed: 4, failures: ['a', 'b', 'c', 'd'] };
  assert.equal(lastNightView(null), null);
  assert.deepEqual(lastNightView({ ...base, status: 'finished' }), { tone: 'fail', headline: '4 tests failed', detail: '1 of 5 passed. Failed: a, b, c and 1 more.', href: '/runs/run%201/' });
  assert.equal(lastNightView({ ...base, status: 'finished', passed: 5, failed: 0, failures: [] })?.tone, 'pass');
  assert.equal(lastNightView({ ...base, status: 'running' })?.tone, 'wait');

  const day = (percent: number) => ({ date: '2026-12-01', runs: 1, tests_run: 1, tests_total: 2, percent, passed: 1, failed: 0 });
  const bars = coverageBars([day(50), day(100)], 104, 100);
  assert.deepEqual(bars.map((b) => [b.x, b.y, b.width, b.height, b.value, b.day]), [[2, 50, 48, 50, '50%', '1 Dec'], [54, 0, 48, 100, '100%', '1 Dec']]);
  const wide = coverageBars([day(50), day(100)], 1000, 100);
  assert.ok(wide.every((b) => b.width === 72), 'two days on a wide card stay bars, not walls');
  const month = coverageBars(Array.from({ length: 30 }, () => day(80)), 600, 100);
  assert.ok(month.filter((b) => b.day).length <= 8, 'a month names about seven days, not thirty');
  assert.ok(month[0]!.day && month[29]!.day, 'the first and last day are named');
  assert.match(bars[0]!.label, /1 Dec: 1 of 2 tests ran \(50%\)/);
  assert.deepEqual(coverageBars([], 100, 100), []);

  assert.deepEqual(flakyName({ title: 'checkout-load', test_id: 'checkout-load' }), { title: 'checkout-load' }, 'a title that only repeats the id shows once');
  assert.deepEqual(flakyName({ title: 'A shopper pays by card', test_id: 'checkout-card' }), { title: 'A shopper pays by card', id: 'checkout-card' });
  assert.deepEqual(flakyName({ title: '', test_id: 'x' }), { title: 'x' });

  const stats = timeSavedStats({ cases: 3, manual_ms_per_case: 300_000, automated_ms: 30_000, saved_ms: 870_000, cache_hits: 2, assumption: 'x' });
  assert.deepEqual(stats.map((s) => s.value), ['15 min', '3', '2']);
});

test('the pages fill from their own API path through a script file and keep the empty state', () => {
  const homePage = readFileSync('web/src/pages/index.astro', 'utf8');
  const insightsPage = readFileSync('web/src/pages/insights/index.astro', 'utf8');
  assert.match(homePage, /<script src="\.\.\/components\/insights\/home\.ts"><\/script>/);
  assert.match(insightsPage, /<script src="\.\.\/\.\.\/components\/insights\/page\.ts"><\/script>/);
  assert.match(insightsPage, /export const nav = \{ label: 'Insights', order: 70, icon: 'chart' \}/);
  for (const [page, slots] of [
    [homePage, ['tasks', 'trend', 'last-night', 'empty', 'content']],
    [insightsPage, ['coverage', 'time-saved', 'flaky', 'empty', 'content']],
  ] as const) {
    for (const s of slots) assert.match(page, new RegExp(`data-slot="${s}"`), s);
    assert.match(page, /<Empty /);
  }
  assert.match(readFileSync('web/src/components/insights/home.ts', 'utf8'), /getJson<HomeBody>\('insights\/home'\)/);
  assert.match(readFileSync('web/src/components/insights/page.ts', 'utf8'), /getJson<InsightsBody>\('insights'\)/);
  const render = readFileSync('web/src/components/insights/render.ts', 'utf8');
  assert.doesNotMatch(render, /innerHTML|outerHTML|insertAdjacentHTML|\.style\b|setAttribute\('style'/, 'API text goes in as text, and no style attributes');
});
