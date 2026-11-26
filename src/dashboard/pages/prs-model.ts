/**
 * Pull requests as a person reads them: one row per PR from its verdict.v1 files (Q5), newest head first,
 * with the runs behind each verdict. A verdict whose run is still going reads as Checking.
 */
import type { RunV1, TestV1, VerdictV1 } from '../../contracts/index.ts';
import type { Store } from '../data.ts';
import type { Status } from '../html.ts';

export type VerdictKey = VerdictV1['verdict'] | 'checking';

export const VERDICT: Record<VerdictKey, { label: string; status: Status; sentence: string }> = {
  pass: { label: 'Pass', status: 'pass', sentence: 'Every flow this change touches passed.' },
  fail: { label: 'Fail', status: 'fail', sentence: 'A flow this change touches is broken.' },
  unverified: { label: 'Unverified', status: 'wait', sentence: 'Some changed flows have no test, or their tests did not finish.' },
  skipped: { label: 'Not needed', status: '', sentence: 'The change touches no user flow.' },
  checking: { label: 'Checking', status: 'info', sentence: 'Tests for this change are running now.' },
};

export interface Check {
  verdict: VerdictV1;
  run?: RunV1;
  key: VerdictKey;
}

export interface PrView {
  repo: string;
  number: number;
  /** Newest first. The first one is the current verdict. */
  checks: Check[];
  current: Check;
}

export interface FlowResult {
  flow: string;
  status: Status;
  label: string;
  tests: { id: string; status: string }[];
  why: string;
}

const checkedAt = (c: Check) => c.run?.started_at ?? '';

export function checkOf(store: Store, v: VerdictV1): Check {
  const run = v.run_id ? store.run(v.run_id) : undefined;
  const running = !!run && !run.ended_at;
  return { verdict: v, run, key: running ? 'checking' : v.verdict };
}

export function prViews(store: Store): PrView[] {
  const groups = new Map<string, Check[]>();
  for (const v of store.verdicts()) {
    const k = `${v.pr.repo}#${v.pr.number}`;
    const list = groups.get(k) ?? [];
    list.push(checkOf(store, v));
    groups.set(k, list);
  }
  return [...groups.values()]
    .map((checks) => {
      checks.sort((a, b) => checkedAt(b).localeCompare(checkedAt(a)));
      const first = checks[0]!;
      return { repo: first.verdict.pr.repo, number: first.verdict.pr.number, checks, current: first };
    })
    .sort((a, b) => b.number - a.number || a.repo.localeCompare(b.repo));
}

export const prHref = (p: { repo: string; number: number }, many = false): string =>
  `/prs/${p.number}${many ? `?repo=${encodeURIComponent(p.repo)}` : ''}`;

/** What happened to each flow the diff reached, from the verdict's reasons and the run's cases. */
export function flowResults(c: Check, tests: TestV1[]): FlowResult[] {
  const v = c.verdict;
  return v.affected_flows.map((flow) => {
    const reasons = v.reasons.filter((r) => r.flow === flow);
    const ids = new Set([...tests.filter((t) => t.flow === flow).map((t) => t.id), ...reasons.map((r) => r.test_id).filter((x): x is string => !!x)]);
    const ran = [...ids].map((id) => ({ id, status: c.run?.cases.find((x) => x.test_id === id)?.status ?? 'not run' }));
    const failed = ran.some((t) => t.status === 'failed' || t.status === 'error') || reasons.some((r) => v.for_agent.failing_tests.includes(r.test_id ?? ''));
    const running = ran.some((t) => t.status === 'running' || t.status === 'queued');
    const passed = ran.length > 0 && ran.every((t) => t.status === 'passed');
    const why = reasons[0]?.message ?? (ran.length === 0 ? 'No test covers this flow.' : '');
    if (failed) return { flow, status: 'fail', label: 'Failed', tests: ran, why: why || 'A test in this flow failed.' };
    if (running) return { flow, status: 'info', label: 'Checking', tests: ran, why: why || 'Tests are running.' };
    if (passed) return { flow, status: 'pass', label: 'Passed', tests: ran, why: why || `${ran.length} ${ran.length === 1 ? 'test' : 'tests'} passed.` };
    return { flow, status: 'wait', label: 'Unverified', tests: ran, why: why || 'The tests did not finish.' };
  });
}

/** Turns an evidence file path from a verdict into its page, when it names a run and a test. */
export function evidencePageFor(ref: string): string | undefined {
  const m = /evidence\/([^/]+)\/([^/]+)\.json$/.exec(ref);
  return m ? `/runs/${encodeURIComponent(m[1]!)}/cases/${encodeURIComponent(m[2]!)}` : undefined;
}
