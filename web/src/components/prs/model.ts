/**
 * The pull requests page model: what `/api/v1/prs` returns and how each row reads on screen. Pure and DOM free, so
 * test/web-prs.test.ts runs it under node and the page script (prs.ts) only turns it into elements.
 */
import { getJson } from '../../lib/api.ts';

export type Outcome = 'fully-verified' | 'partially-verified' | 'bugs-found' | 'cant-verify';
export type Risk = 'low' | 'medium' | 'high' | 'unknown';
export type ItemStatus = 'pending' | 'passed' | 'failed' | 'skipped';
export type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'mute';

export interface PrRow {
  repo: string;
  number: number;
  head_sha: string;
  verdict: 'pass' | 'fail' | 'unverified' | 'skipped';
  outcome: Outcome;
  risk: Risk | null;
  live: boolean;
  run_id: string;
  summary: string;
  affected_flows: string[];
  checklist: { flow: string; test_id: string; status: ItemStatus }[];
}

export interface Badge {
  label: string;
  tone: Tone;
}

export const OUTCOME_BADGE: Record<Outcome, Badge> = {
  'fully-verified': { label: 'Fully verified', tone: 'ok' },
  'partially-verified': { label: 'Partially verified', tone: 'warn' },
  'bugs-found': { label: 'Bugs found', tone: 'bad' },
  'cant-verify': { label: "Can't verify", tone: 'mute' },
};

export const RISK_BADGE: Record<Risk, Badge> = {
  high: { label: 'qa:risk:high', tone: 'bad' },
  medium: { label: 'qa:risk:medium', tone: 'warn' },
  low: { label: 'qa:risk:low', tone: 'ok' },
  unknown: { label: 'qa:risk:unknown', tone: 'mute' },
};

export const ITEM: Record<ItemStatus, { mark: string; word: string; tone: Tone }> = {
  passed: { mark: '✓', word: 'passed', tone: 'ok' },
  failed: { mark: '✕', word: 'failed', tone: 'bad' },
  pending: { mark: '○', word: 'pending', tone: 'info' },
  skipped: { mark: '-', word: 'skipped', tone: 'mute' },
};

const FALLBACK: Badge = { label: 'Unknown', tone: 'mute' };

export interface CheckLine {
  flow: string;
  testId: string;
  mark: string;
  word: string;
  tone: Tone;
}

export interface PrView {
  key: string;
  title: string;
  repo: string;
  sha: string;
  outcome: Badge;
  risk: Badge | null;
  live: boolean;
  summary: string;
  progress: string;
  lines: CheckLine[];
}

/**
 * One row as the page shows it. An outcome the page does not know reads as Unknown, never blank. A verdict with no
 * risk shows no risk label.
 */
export function prView(p: PrRow): PrView {
  const lines = p.checklist.map((i) => ({ flow: i.flow, testId: i.test_id, ...(ITEM[i.status] ?? ITEM.pending) }));
  const done = p.checklist.filter((i) => i.status !== 'pending').length;
  return {
    key: `${p.repo}#${p.number}@${p.head_sha}`,
    title: `#${p.number}`,
    repo: p.repo,
    sha: p.head_sha.slice(0, 7),
    outcome: OUTCOME_BADGE[p.outcome] ?? FALLBACK,
    risk: p.risk ? (RISK_BADGE[p.risk] ?? { label: `qa:risk:${p.risk}`, tone: 'mute' }) : null,
    live: p.live,
    summary: p.summary,
    progress: progressOf(p, done),
    lines,
  };
}

/** `2 of 3 checked`; with no lines, either the diff reached no flow or no test covers the flows it reached. */
function progressOf(p: PrRow, done: number): string {
  if (p.checklist.length) return `${done} of ${p.checklist.length} checked`;
  const n = p.affected_flows.length;
  if (n === 0) return 'No flows affected';
  return n === 1 ? 'No test covers the affected flow yet' : `No test covers the ${n} affected flows yet`;
}

export const FILTERS: { value: '' | Outcome; label: string }[] = [
  { value: '', label: 'All' },
  ...(Object.keys(OUTCOME_BADGE) as Outcome[]).map((o) => ({ value: o, label: OUTCOME_BADGE[o].label })),
];

/** How long to wait before the next fetch: soon while a checklist is still filling in, never once all are settled. */
export const LIVE_MS = 5000;
export function nextPoll(rows: PrRow[]): number | undefined {
  return rows.some((r) => r.live) ? LIVE_MS : undefined;
}

export type Loaded = { state: 'list'; rows: PrView[]; poll?: number } | { state: 'empty' } | { state: 'error'; message: string };

/** Fetches the list. An empty list, a failure and a list each get their own state. */
export async function loadPrs(outcome: '' | Outcome, fetcher: typeof fetch = fetch): Promise<Loaded> {
  const res = await getJson<{ prs: PrRow[] }>(outcome ? `prs?outcome=${encodeURIComponent(outcome)}` : 'prs', fetcher);
  if (!res.ok) return { state: 'error', message: res.message };
  const rows = Array.isArray(res.data?.prs) ? res.data.prs : [];
  if (rows.length === 0) return { state: 'empty' };
  const poll = nextPoll(rows);
  return { state: 'list', rows: rows.map(prView), ...(poll ? { poll } : {}) };
}
