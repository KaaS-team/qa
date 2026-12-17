/**
 * The Issues page, as data. Pure, so node tests it without a browser: which tab is on, what each row says, and how
 * the tracker sync and dedupe lines read. `client.ts` turns this into DOM. The shape mirrors
 * GET /api/v1/issues-board (src/dashboard/api/routes/issues-board.ts).
 */
export type Status = 'open' | 'resolved' | 'ignored';
export type Tracker = 'jira' | 'linear';

export interface BoardIssue {
  fingerprint: string;
  title: string;
  mode: string;
  kind: string;
  severity: 'info' | 'minor' | 'major' | 'critical';
  status: Status;
  detail?: string;
  first_run: string;
  last_seen_run: string;
  missed_runs: number;
  resolved_by?: 'auto' | 'tracker' | 'manual';
  external?: { tracker: Tracker; id: string; url: string };
  occurrences: number;
  runs: number;
  evidence: number;
}

export interface Board {
  counts: Record<Status, number>;
  dedupe: { findings: number; issues: number; folded: number };
  sync: { trackers: { tracker: Tracker; linked: number; open: number; closed_upstream: number }[]; unfiled: number };
  issues: BoardIssue[];
}

export const TABS: readonly { id: Status; label: string; empty: string }[] = [
  { id: 'open', label: 'Open', empty: 'No open issues. A finding opens one here, and a fix closes it after a few clean runs.' },
  { id: 'resolved', label: 'Resolved', empty: 'Nothing resolved yet. Issues land here when a fix holds or the ticket closes in the tracker.' },
  { id: 'ignored', label: 'Ignored', empty: 'Nothing ignored. An ignored issue stays quiet even when the finding comes back.' },
];

const TRACKER_NAME: Record<Tracker, string> = { jira: 'Jira', linear: 'Linear' };
const RESOLVED_BY: Record<NonNullable<BoardIssue['resolved_by']>, string> = {
  auto: 'Resolved after clean runs',
  tracker: 'Closed in the tracker',
  manual: 'Resolved by hand',
};

/** The tab named by a URL hash such as `#resolved`; anything else is open. */
export function tabFromHash(hash: string): Status {
  const id = hash.replace(/^#/, '');
  return TABS.some((t) => t.id === id) ? (id as Status) : 'open';
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** Only http and https links render, so a ticket url from the store can never run script. */
export function safeUrl(url: string): string | undefined {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : undefined;
  } catch {
    return undefined;
  }
}

export interface Row {
  fingerprint: string;
  title: string;
  severity: BoardIssue['severity'];
  /** `api / server-error` */
  where: string;
  /** `Seen 4 times in 3 runs`, the dedupe count for this issue. */
  seen: string;
  /** True when duplicates were folded into this issue. */
  deduped: boolean;
  /** `Last seen in run-0042`, or how it was resolved. */
  state: string;
  ticket?: { label: string; href?: string };
}

export function rowOf(i: BoardIssue): Row {
  const state =
    i.status === 'resolved' && i.resolved_by
      ? RESOLVED_BY[i.resolved_by]
      : i.status === 'open' && i.missed_runs > 0
        ? `Missing for ${plural(i.missed_runs, 'run')}, last seen in ${i.last_seen_run}`
        : `Last seen in ${i.last_seen_run}`;
  const href = i.external ? safeUrl(i.external.url) : undefined;
  return {
    fingerprint: i.fingerprint,
    title: i.title,
    severity: i.severity,
    where: `${i.mode} / ${i.kind}`,
    seen: `Seen ${plural(i.occurrences, 'time')} in ${plural(i.runs, 'run')}`,
    deduped: i.occurrences > 1,
    state,
    ...(i.external ? { ticket: { label: `${TRACKER_NAME[i.external.tracker]} ${i.external.id}`, ...(href ? { href } : {}) } } : {}),
  };
}

/** The rows on one tab, in the order the API sent them (severity first). */
export function rowsFor(board: Board, tab: Status): Row[] {
  return board.issues.filter((i) => i.status === tab).map(rowOf);
}

/** One line per tracker, plus the open issues no tracker has yet. */
export function syncLines(board: Board): string[] {
  const out = board.sync.trackers.map(
    (t) => `${TRACKER_NAME[t.tracker]}: ${plural(t.linked, 'ticket')} linked, ${t.open} open, ${t.closed_upstream} closed there`,
  );
  if (!out.length) out.push('No tracker linked. Run kaas-qa sync with a tracker config to file open issues.');
  if (board.sync.unfiled > 0) out.push(`${plural(board.sync.unfiled, 'open issue')} not filed yet; the next sync files ${board.sync.unfiled === 1 ? 'it' : 'them'}.`);
  return out;
}

/** `12 findings folded into 5 issues (7 duplicates)`. */
export function dedupeLine(board: Board): string {
  const d = board.dedupe;
  return `${plural(d.findings, 'finding')} folded into ${plural(d.issues, 'issue')} (${plural(d.folded, 'duplicate')})`;
}
