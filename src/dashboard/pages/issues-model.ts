/**
 * The issue a person reads: the stored issue plus what the runs say about it. Repro steps come from the
 * test file, the failing step and evidence from the bundle, severity and first and last seen from the runs.
 * Pure over the store, so the list, the detail page and the filing preview agree.
 */
import type { EvidenceV1, RunV1, TestV1 } from '../../contracts/index.ts';
import { bugBody, fingerprint, type BugReport } from '../../integrations/bugs.ts';
import type { Issue } from '../../mcp/jobs.ts';
import { findFailure } from '../../pr/verdict.ts';
import type { Store } from '../data.ts';
import type { Status } from '../html.ts';

export type Severity = 'critical' | 'high' | 'medium' | 'low';

export const SEVERITIES: Severity[] = ['critical', 'high', 'medium', 'low'];

export const SEVERITY: Record<Severity, { label: string; status: Status; rank: number }> = {
  critical: { label: 'Critical', status: 'fail', rank: 0 },
  high: { label: 'High', status: 'wait', rank: 1 },
  medium: { label: 'Medium', status: 'info', rank: 2 },
  low: { label: 'Low', status: '', rank: 3 },
};

export const ISSUE_STATE: Record<Issue['status'], { label: string; status: Status }> = {
  open: { label: 'Open', status: 'fail' },
  fixed: { label: 'Fixed', status: 'pass' },
  'wont-fix': { label: 'Won’t fix', status: '' },
};

/** Flows where a failure stops a customer from paying or signing in. */
const CRITICAL_FLOWS = new Set(['checkout', 'payment', 'payments', 'login', 'signin', 'sign-in', 'signup', 'auth']);

export interface Sighting {
  run: RunV1;
  status: string;
}

export interface Repro {
  steps: string[];
  /** Zero-based index of the step that failed, or -1 when no step is known. */
  failedAt: number;
  expected: string[];
  actual: string;
}

export interface IssueView {
  issue: Issue;
  test?: TestV1;
  flow: string;
  severity: Severity;
  /** One plain sentence on why the severity is what it is. */
  severityWhy: string;
  /** Runs where this case failed, oldest first. */
  seen: Sighting[];
  firstSeen: string;
  lastSeen: string;
  /** The newest run where the case passed after it last failed. */
  fixedIn?: RunV1;
  /** The newest run of the case is still going. */
  checking: boolean;
  repro: Repro;
  evidence?: EvidenceV1;
}

const failing = (s: string) => s === 'failed' || s === 'error';

function readSeverity(i: Issue): Severity | undefined {
  // Issues filed by hand or by an agent may carry their own severity. It wins over the derived one.
  const raw = (i as Issue & { severity?: unknown }).severity;
  return typeof raw === 'string' && (SEVERITIES as string[]).includes(raw) ? (raw as Severity) : undefined;
}

function derive(flow: string, evidence: EvidenceV1 | undefined, hasTest: boolean): { severity: Severity; why: string } {
  if (!hasTest) return { severity: 'low', why: 'Recorded by hand, with no test to reproduce it.' };
  const errors = evidence?.steps.some((s) => s.console.some((c) => c.level === 'error') || s.network.some((n) => (n.status ?? 0) >= 500)) ?? false;
  const critical = CRITICAL_FLOWS.has(flow.toLowerCase());
  if (critical && errors) return { severity: 'critical', why: `The ${flow} flow is blocked and the app reported a server or script error.` };
  if (critical) return { severity: 'high', why: `The ${flow} flow did not finish.` };
  if (errors) return { severity: 'high', why: 'The app reported a server or script error.' };
  return { severity: 'medium', why: 'A check in the test did not hold.' };
}

export function issueView(store: Store, issue: Issue, tests: TestV1[] = store.tests(), runs: RunV1[] = store.runs()): IssueView {
  const test = issue.test_id ? tests.find((t) => t.id === issue.test_id) : undefined;
  const history = issue.test_id
    ? runs
        .map((run) => ({ run, status: run.cases.find((c) => c.test_id === issue.test_id)?.status ?? '' }))
        .filter((h) => h.status !== '')
        .sort((a, b) => a.run.started_at.localeCompare(b.run.started_at))
    : [];
  const seen = history.filter((h) => failing(h.status));
  const last = seen[seen.length - 1];
  const after = last ? history.filter((h) => h.run.started_at > last.run.started_at) : [];
  // A pass counts as the fix only once its run has finished; until then the case is being checked.
  const fixedIn = after.find((h) => h.status === 'passed' && h.run.ended_at)?.run;
  const newest = history[history.length - 1];
  const checking = !!newest && !newest.run.ended_at;

  const evRun = issue.run_id ?? last?.run.id;
  const evidence = evRun && issue.test_id ? store.evidence(evRun, issue.test_id)?.bundle : undefined;
  const flow = test?.flow ?? issue.test_id?.split('-')[0] ?? '';
  const own = readSeverity(issue);
  const d = derive(flow, evidence, !!issue.test_id);

  const steps = test?.steps.map((s) => s.text) ?? evidence?.steps.map((s) => s.text) ?? [];
  const f = findFailure(evidence);
  let failedAt = f.step ? steps.findIndex((s) => s === f.step) : -1;
  if (failedAt === -1 && f.step && evidence) failedAt = evidence.steps.findIndex((s) => s.text === f.step);
  const message = evRun ? store.messages(evRun)[issue.test_id ?? ''] : undefined;

  return {
    issue,
    test,
    flow,
    severity: own ?? d.severity,
    severityWhy: own ? 'Set on the issue.' : d.why,
    seen,
    firstSeen: seen[0]?.run.started_at ?? issue.created_at,
    lastSeen: last?.run.started_at ?? issue.created_at,
    fixedIn,
    checking,
    repro: {
      steps,
      failedAt,
      expected: test?.expectations ?? [],
      actual: message || issue.summary || f.actual || 'The test did not finish.',
    },
    evidence,
  };
}

export function issueViews(store: Store): IssueView[] {
  const tests = store.tests();
  const runs = store.runs();
  return store.issues().map((i) => issueView(store, i, tests, runs));
}

/** Open first, then by severity, then the most recently seen. */
export function byPriority(a: IssueView, b: IssueView): number {
  const open = (v: IssueView) => (v.issue.status === 'open' ? 0 : 1);
  return open(a) - open(b) || SEVERITY[a.severity].rank - SEVERITY[b.severity].rank || b.lastSeen.localeCompare(a.lastSeen);
}

/** The bug the Q6 filing code sends for this issue. Evidence links point at the dashboard, never at files. */
export function bugFor(v: IssueView): BugReport {
  const links: string[] = [];
  const run = v.issue.run_id ?? v.seen[v.seen.length - 1]?.run.id;
  if (run && v.issue.test_id) links.push(`/runs/${encodeURIComponent(run)}/cases/${encodeURIComponent(v.issue.test_id)}`);
  links.push(`/issues/${encodeURIComponent(v.issue.id)}`);
  return {
    flow: v.flow || 'manual',
    title: v.issue.title,
    repro_steps: v.repro.steps,
    expected: v.repro.expected.join(' ') || 'The flow completes.',
    actual: v.repro.actual,
    evidence_links: links,
  };
}

export function ticketFor(v: IssueView): { bug: BugReport; fingerprint: string; body: string } {
  const bug = bugFor(v);
  const fp = fingerprint(bug);
  return { bug, fingerprint: fp, body: bugBody(bug, fp) };
}
