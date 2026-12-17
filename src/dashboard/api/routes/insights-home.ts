/**
 * GET /api/v1/insights/home: what the home page shows. Task cards for what needs a person, the coverage trend,
 * and the last scheduled run at a glance.
 */
import type { RunV1, TestV1 } from '../../../contracts/index.ts';
import type { RiskItem } from '../../../coverage/risk.ts';
import type { Issue } from '../../../mcp/jobs.ts';
import { summarizeCases, summarizeRun } from '../../data.ts';
import type { ApiRoute } from '../types.ts';
import { coverageOverTime } from './insights.ts';

export const TREND_DAYS = 14;

export interface TaskCard {
  id: 'start' | 'failing' | 'issues' | 'flaky' | 'never-run' | 'gap';
  tone: 'fail' | 'wait' | 'info';
  title: string;
  detail: string;
  href: string;
  count: number;
}

export interface LastNight {
  id: string;
  status: string;
  started_at: string;
  ended_at: string | null;
  total: number;
  passed: number;
  failed: number;
  failures: string[];
}

export interface Home {
  tasks: TaskCard[];
  trend: { date: string; percent: number }[];
  last_night: LastNight | null;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const names = (xs: string[]) => (xs.length > 3 ? `${xs.slice(0, 3).join(', ')} and ${xs.length - 3} more` : xs.join(', '));

export function taskCards(tests: TestV1[], runs: RunV1[], issues: Issue[], risk: RiskItem[], quarantined: (id: string) => boolean): TaskCard[] {
  const cases = summarizeCases(tests, runs, quarantined);
  if (cases.length === 0) {
    return [{ id: 'start', tone: 'info', title: 'Add an application', detail: 'Point Agentic QA at an app, then write or record its first test.', href: '/apps/', count: 0 }];
  }
  const out: TaskCard[] = [];
  const failing = cases.filter((c) => c.last_status === 'failed' || c.last_status === 'error');
  if (failing.length) {
    const runIds = new Set(failing.map((c) => c.last_run));
    const href = runIds.size === 1 ? `/runs/${encodeURIComponent([...runIds][0]!)}/` : '/runs/';
    out.push({ id: 'failing', tone: 'fail', title: `Fix ${plural(failing.length, 'failing test')}`, detail: names(failing.map((c) => c.title)), href, count: failing.length });
  }
  const open = issues.filter((i) => i.status === 'open');
  if (open.length) out.push({ id: 'issues', tone: 'wait', title: `Triage ${plural(open.length, 'open issue')}`, detail: names(open.map((i) => i.title)), href: '/issues/', count: open.length });
  const flaky = cases.filter((c) => c.flaky);
  if (flaky.length) out.push({ id: 'flaky', tone: 'wait', title: `Steady ${plural(flaky.length, 'flaky test')}`, detail: `Quarantined: ${names(flaky.map((c) => c.title))}`, href: '/insights/#flaky', count: flaky.length });
  const never = cases.filter((c) => c.runs === 0);
  if (never.length) out.push({ id: 'never-run', tone: 'info', title: `Run ${plural(never.length, 'new test')}`, detail: names(never.map((c) => c.title)), href: '/tests/', count: never.length });
  const gaps = risk.filter((r) => r.tests === 0);
  if (gaps.length) {
    const top = gaps[0]!;
    out.push({ id: 'gap', tone: 'info', title: `Cover ${plural(gaps.length, 'untested feature')}`, detail: `Riskiest: ${top.name}, ${plural(top.commits, 'change')} in 90 days.`, href: '/map/', count: gaps.length });
  }
  return out;
}

/** The newest scheduled run, the nightly one. Null when nothing ran on a schedule. */
export function lastNight(runs: RunV1[]): LastNight | null {
  const run = runs.filter((r) => r.trigger === 'schedule').sort((a, b) => b.started_at.localeCompare(a.started_at))[0];
  if (!run) return null;
  const s = summarizeRun(run);
  const failures = run.cases.filter((c) => c.status === 'failed' || c.status === 'error').map((c) => c.test_id);
  return { id: s.id, status: s.status, started_at: s.started_at, ended_at: s.ended_at, total: s.total, passed: s.passed, failed: s.failed, failures };
}

export function home(tests: TestV1[], runs: RunV1[], issues: Issue[], risk: RiskItem[], quarantined: (id: string) => boolean): Home {
  const trend = coverageOverTime(tests, runs)
    .slice(-TREND_DAYS)
    .map((d) => ({ date: d.date, percent: d.percent }));
  return { tasks: taskCards(tests, runs, issues, risk, quarantined), trend, last_night: lastNight(runs) };
}

const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/insights/home',
  scope: 'run.read',
  handler: ({ store }) => ({ body: home(store.tests(), store.runs(), store.issues(), store.risk(), (id) => store.quarantined(id)) }),
};
export default route;
