/**
 * Slack and Teams notifications: a digest of a run's findings or one finding alert, posted to an incoming
 * webhook. The webhook URL is read from a file named in config (`notify.webhook_file`) and never printed or
 * stored. Messages hold only customer-safe fields: severity, mode, title, run link. Never model, tokens or cost.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { FindingV1, RunV1 } from '../contracts/index.ts';
import { redactText } from '../redact/index.ts';
import { loadConfig } from '../runner/run.ts';
import { readFindings } from '../modes/index.ts';
import { defaultFetcher, type Fetcher } from './http.ts';

export interface NotifyConfig {
  /** slack (default) or teams. */
  kind?: 'slack' | 'teams';
  /** File that holds the incoming webhook URL. */
  webhook_file?: string;
  /** Link to a run, with `{run}` replaced by the run id. */
  run_url?: string;
}

const RANK = { critical: 0, major: 1, minor: 2, info: 3 } as const;
const SEVERITIES = ['critical', 'major', 'minor', 'info'] as const;

export function notifyConfig(cwd: string): NotifyConfig {
  const n = (loadConfig(cwd) as { notify?: NotifyConfig }).notify;
  if (!n || typeof n !== 'object') throw new Error('set notify.webhook_file in kaas-qa.config.json');
  return n;
}

export function runLink(cfg: NotifyConfig, runId: string): string {
  return cfg.run_url ? cfg.run_url.replace('{run}', encodeURIComponent(runId)) : `kaas-qa run ${runId}`;
}

const isOpen = (f: FindingV1) => (f.status ?? 'open') === 'open';

/** The digest text: counts by severity, the five worst open findings, a link to the run. */
export function digestText(runId: string, findings: FindingV1[], link: string): string {
  const open = findings.filter(isOpen).sort((a, b) => RANK[a.severity] - RANK[b.severity] || a.id.localeCompare(b.id));
  const counts = SEVERITIES.map((s) => `${s} ${open.filter((f) => f.severity === s).length}`).join(', ');
  const lines = [`Agentic QA digest for run ${runId}`, `Open findings: ${open.length} (${counts})`];
  const top = open.slice(0, 5);
  if (top.length) lines.push('Top findings:', ...top.map((f) => `- [${f.severity}] ${f.mode}: ${redactText(f.title)}`));
  lines.push(`Run: ${link}`);
  return lines.join('\n');
}

export function findingText(f: FindingV1, link: string): string {
  return [`Agentic QA finding: [${f.severity}] ${f.mode}: ${redactText(f.title)}`, `Run: ${link}`].join('\n');
}

/** Slack takes `{text}`; Teams takes a MessageCard. */
export function payload(kind: 'slack' | 'teams', text: string): string {
  if (kind === 'teams') return JSON.stringify({ '@type': 'MessageCard', '@context': 'https://schema.org/extensions', summary: text.split('\n')[0], text });
  return JSON.stringify({ text });
}

async function post(cwd: string, cfg: NotifyConfig, text: string, fetcher: Fetcher): Promise<void> {
  if (!cfg.webhook_file) throw new Error('set notify.webhook_file in kaas-qa.config.json');
  let url: string;
  try {
    url = readFileSync(resolve(cwd, cfg.webhook_file), 'utf8').trim();
  } catch {
    throw new Error('notify.webhook_file could not be read');
  }
  if (!/^https?:\/\//.test(url)) throw new Error('notify.webhook_file must hold an http(s) webhook URL');
  let res;
  try {
    res = await fetcher(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload(cfg.kind ?? 'slack', text) });
  } catch {
    throw new Error('webhook request failed'); // never echo the URL
  }
  if (res.status < 200 || res.status >= 300) throw new Error(`webhook request failed with status ${res.status}`);
}

export interface Notified {
  kind: 'slack' | 'teams';
  sent: 'digest' | 'finding';
  text: string;
}

/** Posts the digest for the run in `runFile` (a run.v1 file). */
export async function sendDigest(cwd: string, runFile: string, fetcher: Fetcher = defaultFetcher): Promise<Notified> {
  const cfg = notifyConfig(cwd);
  let run: RunV1;
  try {
    run = JSON.parse(readFileSync(resolve(cwd, runFile), 'utf8')) as RunV1;
  } catch {
    throw new Error('digest file is not readable JSON');
  }
  if (!run || typeof run.id !== 'string' || !run.id) throw new Error('digest file is not a run.v1 file');
  const text = digestText(run.id, readFindings(cwd, run.id), runLink(cfg, run.id));
  await post(cwd, cfg, text, fetcher);
  return { kind: cfg.kind ?? 'slack', sent: 'digest', text };
}

/** Posts an alert for one finding, by id, from any run. */
export async function sendFinding(cwd: string, id: string, fetcher: Fetcher = defaultFetcher): Promise<Notified> {
  const cfg = notifyConfig(cwd);
  const f = readFindings(cwd).find((x) => x.id === id);
  if (!f) throw new Error(`no finding with id ${id}`);
  const text = findingText(f, runLink(cfg, f.run_id));
  await post(cwd, cfg, text, fetcher);
  return { kind: cfg.kind ?? 'slack', sent: 'finding', text };
}
