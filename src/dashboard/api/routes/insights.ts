/**
 * GET /api/v1/insights: coverage over time, time saved and flaky tests, all derived from the runs in the store.
 * The pure functions here are shared with insights-home.ts, which answers the home page.
 */
import type { RunV1, TestV1 } from '../../../contracts/index.ts';
import { summarizeCases } from '../../data.ts';
import type { ApiRoute } from '../types.ts';

/** What one finished case would take a person to check by hand. Shown in the body, so the number is never a secret. */
export const MANUAL_MS_PER_CASE = 5 * 60_000;

const FINISHED = new Set(['passed', 'failed', 'error']);
const finished = (run: RunV1) => run.cases.filter((c) => FINISHED.has(c.status));

export interface CoverageDay {
  /** UTC date, YYYY-MM-DD. */
  date: string;
  runs: number;
  /** Distinct tests that finished at least once that day. */
  tests_run: number;
  /** Tests known on that day: tests on disk plus any test id seen in a run. */
  tests_total: number;
  percent: number;
  passed: number;
  failed: number;
}

export interface TimeSaved {
  cases: number;
  manual_ms_per_case: number;
  automated_ms: number;
  saved_ms: number;
  /** Cases answered from the replay cache, so no model call was made. */
  cache_hits: number;
  assumption: string;
}

export interface FlakyTest {
  test_id: string;
  title: string;
  runs: number;
  passed: number;
  pass_rate: number;
  /** The flaky ledger in src/heal quarantined it. */
  quarantined: boolean;
  /** Finished outcomes that changed between consecutive runs, oldest to newest. */
  flips: number;
  last_status: string;
}

export interface Insights {
  coverage: CoverageDay[];
  time_saved: TimeSaved;
  flaky: FlakyTest[];
}

export const dayOf = (iso: string): string => (Number.isNaN(Date.parse(iso)) ? '' : new Date(iso).toISOString().slice(0, 10));

/** One point per UTC day that had a finished case, oldest first. */
export function coverageOverTime(tests: TestV1[], runs: RunV1[]): CoverageDay[] {
  const known = new Set(tests.map((t) => t.id));
  const byDay = new Map<string, RunV1[]>();
  for (const run of runs) {
    const d = dayOf(run.started_at);
    if (!d || finished(run).length === 0) continue;
    byDay.set(d, [...(byDay.get(d) ?? []), run]);
  }
  const out: CoverageDay[] = [];
  for (const date of [...byDay.keys()].sort()) {
    const day = byDay.get(date)!;
    const ran = new Set<string>();
    let passed = 0;
    let failed = 0;
    for (const run of day) {
      for (const c of finished(run)) {
        ran.add(c.test_id);
        known.add(c.test_id);
        if (c.status === 'passed') passed++;
        else failed++;
      }
    }
    const total = known.size;
    out.push({ date, runs: day.length, tests_run: ran.size, tests_total: total, percent: total ? Math.round((ran.size / total) * 100) : 0, passed, failed });
  }
  return out;
}

export function timeSaved(runs: RunV1[], manualMs = MANUAL_MS_PER_CASE): TimeSaved {
  let cases = 0;
  let automated = 0;
  let saved = 0;
  let hits = 0;
  for (const run of runs) {
    for (const c of finished(run)) {
      cases++;
      const ms = c.duration_ms ?? 0;
      automated += ms;
      saved += Math.max(0, manualMs - ms);
      if (c.cache_hit) hits++;
    }
  }
  const minutes = Math.round(manualMs / 60_000);
  return {
    cases,
    manual_ms_per_case: manualMs,
    automated_ms: automated,
    saved_ms: saved,
    cache_hits: hits,
    assumption: `Each finished case counts as ${minutes} minutes of checking by hand, less the time the run took.`,
  };
}

/** Tests that are quarantined or changed outcome between runs. Quarantined first, then the lowest pass rate. */
export function flakyTests(tests: TestV1[], runs: RunV1[], quarantined: (id: string) => boolean): FlakyTest[] {
  const history = new Map<string, string[]>();
  for (const run of [...runs].sort((a, b) => a.started_at.localeCompare(b.started_at))) {
    for (const c of finished(run)) history.set(c.test_id, [...(history.get(c.test_id) ?? []), c.status === 'passed' ? 'pass' : 'fail']);
  }
  const out: FlakyTest[] = [];
  for (const row of summarizeCases(tests, runs, quarantined)) {
    const h = history.get(row.test_id) ?? [];
    const flips = h.filter((s, i) => i > 0 && s !== h[i - 1]).length;
    if (!row.flaky && !(h.includes('pass') && h.includes('fail'))) continue;
    out.push({
      test_id: row.test_id,
      title: row.title,
      runs: row.runs,
      passed: row.passed,
      pass_rate: row.runs ? Math.round((row.passed / row.runs) * 100) : 0,
      quarantined: row.flaky,
      flips,
      last_status: row.last_status,
    });
  }
  return out.sort((a, b) => Number(b.quarantined) - Number(a.quarantined) || a.pass_rate - b.pass_rate || a.test_id.localeCompare(b.test_id));
}

export function insights(tests: TestV1[], runs: RunV1[], quarantined: (id: string) => boolean): Insights {
  return { coverage: coverageOverTime(tests, runs), time_saved: timeSaved(runs), flaky: flakyTests(tests, runs, quarantined) };
}

const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/insights',
  scope: 'run.read',
  handler: ({ store }) => ({ body: insights(store.tests(), store.runs(), (id) => store.quarantined(id)) }),
};
export default route;
