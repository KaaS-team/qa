/**
 * Monitor alerts: the tracker issue a failed monitor run files. It is a dry run unless the caller
 * asks to file: the dry run builds the same title, body and fingerprint and writes them under
 * `.kaas-qa/alerts/`, with no network call and no token read.
 */
import { join } from 'node:path';
import type { RunV1 } from '../contracts/index.ts';
import { bugBody, fingerprint, type BugReport, type FiledBug } from '../integrations/bugs.ts';
import { fileBugFromInput } from '../integrations/file-bug.ts';
import { defaultFetcher, type Fetcher } from '../integrations/http.ts';
import { writeJson } from '../mcp/workspace.ts';
import { loadConfig, STATE_DIR } from '../runner/run.ts';
import { planIssue } from './dry-run.ts';

export interface Monitor {
  id: string;
  name: string;
  target_url: string;
}

/** The target without credentials, query or fragment. */
function safeUrl(u: string): string {
  try {
    const x = new URL(u);
    return `${x.origin}${x.pathname}`;
  } catch {
    return 'the target';
  }
}

/**
 * The bug for a failed monitor run. Only test ids and statuses: no step messages, so nothing secret
 * or operator side reaches the customer's tracker. The fingerprint is the monitor and its failing
 * tests, so the tracker also keeps one open issue per failure.
 */
export function monitorBug(m: Monitor, run: RunV1): BugReport {
  const failing = run.cases.filter((c) => c.status === 'failed' || c.status === 'error');
  const where = safeUrl(m.target_url);
  return {
    flow: `monitor:${m.id}`,
    title: `Monitor ${m.name} failed: ${failing.map((c) => c.test_id).join(', ') || 'no test passed'}`.slice(0, 250),
    repro_steps: failing.map((c) => `Run test ${c.test_id} against ${where}: it ends ${c.status}`),
    expected: `Every test in monitor ${m.id} passes against ${where}.`,
    actual: `${failing.length} of ${run.cases.length} tests did not pass: ${failing.map((c) => c.test_id).join(', ')}.`,
    evidence_links: [`kaas-qa run ${run.id}`],
  };
}

export interface Alert {
  monitor: string;
  run: string;
  dry_run: boolean;
  title: string;
  fingerprint: string;
  /** Where the dry run wrote the planned issue. */
  path?: string;
  /** The filed issue, when not a dry run. */
  filed?: FiledBug;
}

export const alertsDir = (root: string) => join(root, STATE_DIR, 'alerts');

/**
 * Files, or with `dryRun` plans, the issue for a failed monitor run. Filing reads `tracker` in
 * kaas-qa.config.json, the same shape as a `file-bug` input file without `bug`.
 */
export async function alertMonitor(root: string, m: Monitor, run: RunV1, o: { dryRun: boolean; fetcher?: Fetcher }): Promise<Alert> {
  const bug = monitorBug(m, run);
  const fp = fingerprint(bug);
  const base = { monitor: m.id, run: run.id, title: bug.title, fingerprint: fp };
  const tracker = (loadConfig(root) as { tracker?: Record<string, unknown> }).tracker;
  if (o.dryRun) {
    let planned: unknown;
    try {
      planned = planIssue({ ...tracker, bug });
    } catch {
      planned = { tracker: 'unset', destination: '', title: bug.title, labels: [], body: bugBody(bug, fp), fingerprint: fp };
    }
    const path = join(alertsDir(root), `${`${m.id}-${run.id}`.replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
    writeJson(path, { ...base, dry_run: true, issue: planned });
    return { ...base, dry_run: true, path };
  }
  if (!tracker || typeof tracker !== 'object') throw new Error('set tracker in kaas-qa.config.json to file monitor alerts');
  const filed = await fileBugFromInput({ ...tracker, bug }, o.fetcher ?? defaultFetcher);
  return { ...base, dry_run: false, filed };
}
