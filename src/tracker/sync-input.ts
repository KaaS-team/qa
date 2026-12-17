/** Shared by `kaas-qa sync` and the MCP tool: read the config, ingest findings, sync, save. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { BugTarget } from '../integrations/bugs.ts';
import { asRecord, asString, defaultFetcher, type Fetcher } from '../integrations/http.ts';
import { syncIssues, type SyncResult } from '../integrations/sync.ts';
import { readFindings } from '../modes/index.ts';
import { DEFAULT_RESOLVE_AFTER, ingestRun, loadStore, saveStore, type IssueRecord } from './lifecycle.ts';

export interface SyncOptions {
  /** Config file: { tracker, site?, project?, teamId?, tokenFile, email? }. Omit to only update the lifecycle. */
  config?: string;
  resolveAfter?: number;
  dryRun?: boolean;
}

export interface SyncReport extends SyncResult {
  ingested: string[];
  open: number;
  resolved: number;
  ignored: number;
  issues: IssueRecord[];
}

export function targetFromConfig(cwd: string, path: string): BugTarget {
  const c = asRecord(JSON.parse(readFileSync(resolve(cwd, path), 'utf8')));
  const tokenFile = asString(c.tokenFile);
  if (!tokenFile) throw new Error('tokenFile is required: the path to a file holding the tracker token');
  const auth = { token: readFileSync(resolve(cwd, tokenFile), 'utf8').trim(), email: asString(c.email) || undefined };
  const tracker = asString(c.tracker);
  if (tracker === 'jira') {
    if (!asString(c.site) || !asString(c.project)) throw new Error('jira needs a site and a project');
    return { tracker, site: asString(c.site), project: asString(c.project), auth };
  }
  if (tracker === 'linear') {
    if (!asString(c.teamId)) throw new Error('linear needs a teamId');
    return { tracker, teamId: asString(c.teamId), auth };
  }
  throw new Error('tracker must be jira or linear');
}

/** Ingests every run not yet seen, in run id order, then syncs with the tracker when a config is given. */
export async function runSync(cwd: string, opts: SyncOptions, fetcher: Fetcher = defaultFetcher): Promise<SyncReport> {
  const store = loadStore(cwd);
  const all = readFindings(cwd);
  const runIds = [...new Set(all.map((f) => f.run_id))].sort();
  const ingested: string[] = [];
  let cur = store;
  for (const id of runIds) {
    if (cur.runs.includes(id)) continue;
    cur = ingestRun(cur, id, all.filter((f) => f.run_id === id), opts.resolveAfter ?? DEFAULT_RESOLVE_AFTER);
    ingested.push(id);
  }
  let result: SyncResult = { pulled: [], pushed: [], errors: [] };
  if (opts.config && !opts.dryRun) result = await syncIssues(fetcher, targetFromConfig(cwd, opts.config), cur);
  else if (opts.config) targetFromConfig(cwd, opts.config);
  if (!opts.dryRun) saveStore(cwd, cur);
  const count = (s: string) => cur.issues.filter((i) => i.status === s).length;
  return { ...result, ingested, open: count('open'), resolved: count('resolved'), ignored: count('ignored'), issues: cur.issues };
}
