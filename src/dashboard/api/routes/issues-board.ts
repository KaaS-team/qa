/**
 * B04: the issue board behind the web Issues page. Reads the A16 lifecycle store (`.kaas-qa/tracker/issues.json`)
 * and the stored findings under the dashboard root, and answers one issue per fingerprint with how many findings
 * folded into it, the open, resolved and ignored counts, and where each tracker's sync stands.
 *
 *   GET /api/v1/issues-board            every issue
 *   GET /api/v1/issues-board?status=open|resolved|ignored
 */
import type { FindingV1 } from '../../../contracts/index.ts';
import { readFindings } from '../../../modes/index.ts';
import { loadStore, type ExternalRef, type IssueRecord, type IssueStatus, type IssueStore } from '../../../tracker/index.ts';
import type { ApiRoute } from '../types.ts';

export const STATUSES: readonly IssueStatus[] = ['open', 'resolved', 'ignored'];
const TRACKERS: readonly ExternalRef['tracker'][] = ['jira', 'linear'];
const RANK: Record<FindingV1['severity'], number> = { critical: 0, major: 1, minor: 2, info: 3 };

export interface BoardIssue {
  fingerprint: string;
  title: string;
  mode: IssueRecord['mode'];
  kind: string;
  severity: IssueRecord['severity'];
  status: IssueStatus;
  detail?: string;
  first_run: string;
  last_seen_run: string;
  missed_runs: number;
  resolved_by?: IssueRecord['resolved_by'];
  external?: ExternalRef;
  /** Findings with this fingerprint, across every run. More than one means duplicates were folded into this issue. */
  occurrences: number;
  /** Distinct runs the finding showed up in. */
  runs: number;
  evidence: number;
}

export interface TrackerSync {
  tracker: ExternalRef['tracker'];
  /** Issues with a ticket in this tracker. */
  linked: number;
  /** Linked and still open here: the next pull asks the tracker whether the ticket closed. */
  open: number;
  /** Resolved because the ticket closed in the tracker. */
  closed_upstream: number;
}

export interface Board {
  counts: Record<IssueStatus, number>;
  dedupe: {
    /** Findings that map to an issue. */
    findings: number;
    issues: number;
    /** Findings folded into an existing issue instead of opening a new one. */
    folded: number;
  };
  sync: {
    trackers: TrackerSync[];
    /** Open issues with no ticket yet: the next push files them. */
    unfiled: number;
  };
  issues: BoardIssue[];
}

/** Pure: the board for one lifecycle store and every stored finding, optionally narrowed to one status. */
export function buildBoard(store: IssueStore, findings: FindingV1[], status?: IssueStatus): Board {
  const byFp = new Map<string, { n: number; runs: Set<string> }>();
  for (const f of findings) {
    const cur = byFp.get(f.fingerprint) ?? { n: 0, runs: new Set<string>() };
    cur.n += 1;
    cur.runs.add(f.run_id);
    byFp.set(f.fingerprint, cur);
  }
  const all: BoardIssue[] = store.issues.map((i) => {
    const seen = byFp.get(i.fingerprint);
    return {
      fingerprint: i.fingerprint,
      title: i.title,
      mode: i.mode,
      kind: i.kind,
      severity: i.severity,
      status: i.status,
      ...(i.detail ? { detail: i.detail } : {}),
      first_run: i.first_run,
      last_seen_run: i.last_seen_run,
      missed_runs: i.missed_runs,
      ...(i.resolved_by ? { resolved_by: i.resolved_by } : {}),
      ...(i.external ? { external: { tracker: i.external.tracker, id: i.external.id, url: i.external.url } } : {}),
      // An issue always stands for at least the one finding that opened it, even after old findings are pruned.
      occurrences: Math.max(1, seen?.n ?? 0),
      runs: Math.max(1, seen?.runs.size ?? 0),
      evidence: i.evidence_refs.length,
    };
  });
  const counts = { open: 0, resolved: 0, ignored: 0 } as Record<IssueStatus, number>;
  for (const i of all) counts[i.status] += 1;
  const findingsTotal = all.reduce((n, i) => n + i.occurrences, 0);
  const trackers = TRACKERS.map((t) => {
    const linked = all.filter((i) => i.external?.tracker === t);
    return {
      tracker: t,
      linked: linked.length,
      open: linked.filter((i) => i.status === 'open').length,
      closed_upstream: linked.filter((i) => i.resolved_by === 'tracker').length,
    };
  }).filter((t) => t.linked > 0);
  const issues = all
    .filter((i) => !status || i.status === status)
    .sort((a, b) => RANK[a.severity] - RANK[b.severity] || b.occurrences - a.occurrences || a.title.localeCompare(b.title));
  return {
    counts,
    dedupe: { findings: findingsTotal, issues: all.length, folded: findingsTotal - all.length },
    sync: { trackers, unfiled: all.filter((i) => i.status === 'open' && !i.external).length },
    issues,
  };
}

const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/issues-board',
  scope: 'run.read',
  handler({ store, query }) {
    const status = query.get('status') ?? '';
    if (status && !STATUSES.includes(status as IssueStatus)) return { status: 400, body: { error: 'status must be open, resolved or ignored' } };
    return { body: buildBoard(loadStore(store.root), readFindings(store.root), (status || undefined) as IssueStatus | undefined) };
  },
};
export default route;
