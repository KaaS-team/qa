/** Private runner: runs a job inside the customer's network and sends only the redacted result out. */
import { defaultRules, redactText } from '../redact/index.ts';
import type { RedactRules } from '../redact/index.ts';

export interface Job {
  id: string;
  /** A kaas-qa command name, for example run. */
  command: string;
  args: string[];
}

export interface JobResult {
  id: string;
  exit_code: number;
  lines: string[];
  finished_at: string;
}

/** Commands a job may name. Anything that opens a listener or starts a server is refused. */
const ALLOWED = new Set(['run', 'compile', 'explore', 'heal', 'verdict', 'coverage']);

export function parseJob(input: unknown): Job {
  const j = input as Partial<Job> | null;
  if (!j || typeof j.id !== 'string' || !/^[\w.-]{1,80}$/.test(j.id)) throw new Error('job needs an id of letters, digits, dot, dash or underscore');
  if (typeof j.command !== 'string' || !ALLOWED.has(j.command)) throw new Error(`job command must be one of: ${[...ALLOWED].join(', ')}`);
  if (!Array.isArray(j.args) || j.args.some((a) => typeof a !== 'string')) throw new Error('job args must be a list of strings');
  return { id: j.id, command: j.command, args: j.args };
}

export interface RunJobDeps {
  /** Runs one kaas-qa command and returns its exit code, passing each output line to `out`. */
  execute(command: string, args: string[], out: (line: string) => void): Promise<number>;
  /** Sends the result out. This is the only network call the runner makes for a job. */
  send(result: JobResult): Promise<void>;
  rules?: RedactRules;
  now?: () => Date;
}

export async function runJob(job: Job, deps: RunJobDeps): Promise<JobResult> {
  const rules = deps.rules ?? defaultRules;
  const lines: string[] = [];
  let code: number;
  try {
    code = await deps.execute(job.command, job.args, (l) => lines.push(redactText(l, rules)));
  } catch {
    lines.push('job failed to start');
    code = 1;
  }
  const result: JobResult = { id: job.id, exit_code: code, lines, finished_at: (deps.now ?? (() => new Date()))().toISOString() };
  await deps.send(result);
  return result;
}

function checkUrl(u: string): URL {
  const url = new URL(u);
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error('control and results URLs must use https');
  return url;
}

export function httpSend(resultsUrl: string, token: string): (r: JobResult) => Promise<void> {
  const url = checkUrl(resultsUrl);
  return async (r) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(r),
    });
    if (!res.ok) throw new Error(`results endpoint answered ${res.status}`);
  };
}

/** Ask the control URL for one job. Outbound only. Returns undefined when none is waiting (204). */
export async function pollOnce(pollUrl: string, token: string): Promise<Job | undefined> {
  const res = await fetch(checkUrl(pollUrl), { headers: token ? { authorization: `Bearer ${token}` } : {} });
  if (res.status === 204) return undefined;
  if (!res.ok) throw new Error(`control endpoint answered ${res.status}`);
  return parseJob(await res.json());
}
