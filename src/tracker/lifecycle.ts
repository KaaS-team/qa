/**
 * Issue lifecycle. Findings become issues, one per fingerprint, in `.kaas-qa/tracker/issues.json`.
 * A finding seen again keeps its issue open. One not seen for `resolveAfter` runs resolves itself.
 * A resolved issue that comes back reopens. An ignored issue stays ignored.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { FindingV1 } from '../contracts/index.ts';

export type IssueStatus = 'open' | 'resolved' | 'ignored';

export interface ExternalRef {
  tracker: 'jira' | 'linear';
  id: string;
  url: string;
}

export interface IssueRecord {
  fingerprint: string;
  title: string;
  mode: FindingV1['mode'];
  kind: string;
  severity: FindingV1['severity'];
  detail?: string;
  evidence_refs: string[];
  status: IssueStatus;
  first_run: string;
  last_seen_run: string;
  /** Runs in a row where the finding did not show up. */
  missed_runs: number;
  resolved_by?: 'auto' | 'tracker' | 'manual';
  external?: ExternalRef;
}

export interface IssueStore {
  issues: IssueRecord[];
  /** Run ids already ingested, so a rerun of the same ingest changes nothing. */
  runs: string[];
}

export const DEFAULT_RESOLVE_AFTER = 3;
const FILE = join('.kaas-qa', 'tracker', 'issues.json');

export function loadStore(cwd: string): IssueStore {
  const p = join(cwd, FILE);
  if (!existsSync(p)) return { issues: [], runs: [] };
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8')) as Partial<IssueStore>;
    return { issues: Array.isArray(raw.issues) ? raw.issues : [], runs: Array.isArray(raw.runs) ? raw.runs : [] };
  } catch {
    return { issues: [], runs: [] };
  }
}

export function saveStore(cwd: string, store: IssueStore): void {
  const p = join(cwd, FILE);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(store, null, 2) + '\n');
}

/** Applies one run's findings. `findings` must be every finding of that run (a clean run passes none). */
export function ingestRun(store: IssueStore, runId: string, findings: FindingV1[], resolveAfter = DEFAULT_RESOLVE_AFTER): IssueStore {
  if (store.runs.includes(runId)) return store;
  const n = Math.max(1, Math.floor(resolveAfter));
  const issues = store.issues.map((i) => ({ ...i }));
  const byFp = new Map(issues.map((i) => [i.fingerprint, i]));
  const seen = new Set<string>();
  for (const f of findings) {
    if (f.status === 'resolved') continue;
    seen.add(f.fingerprint);
    const cur = byFp.get(f.fingerprint);
    if (!cur) {
      const made: IssueRecord = {
        fingerprint: f.fingerprint,
        title: f.title,
        mode: f.mode,
        kind: f.kind,
        severity: f.severity,
        ...(f.detail ? { detail: f.detail } : {}),
        evidence_refs: [...f.evidence_refs],
        status: f.status === 'ignored' ? 'ignored' : 'open',
        first_run: runId,
        last_seen_run: runId,
        missed_runs: 0,
      };
      issues.push(made);
      byFp.set(made.fingerprint, made);
      continue;
    }
    cur.last_seen_run = runId;
    cur.missed_runs = 0;
    cur.severity = f.severity;
    cur.evidence_refs = [...new Set([...cur.evidence_refs, ...f.evidence_refs])];
    if (cur.status === 'resolved') {
      cur.status = 'open';
      delete cur.resolved_by;
    }
  }
  for (const i of issues) {
    if (seen.has(i.fingerprint) || i.status !== 'open') continue;
    i.missed_runs += 1;
    if (i.missed_runs >= n) {
      i.status = 'resolved';
      i.resolved_by = 'auto';
    }
  }
  return { issues, runs: [...store.runs, runId] };
}

/** Sets a status by hand. Returns false when no issue has that fingerprint. */
export function setStatus(store: IssueStore, fingerprint: string, status: IssueStatus): boolean {
  const i = store.issues.find((x) => x.fingerprint === fingerprint);
  if (!i) return false;
  i.status = status;
  i.missed_runs = 0;
  if (status === 'resolved') i.resolved_by = 'manual';
  else delete i.resolved_by;
  return true;
}
