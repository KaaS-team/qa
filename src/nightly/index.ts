/**
 * The nightly plan: regression suite, knowledge re-crawl, then each configured mode. Every step is skippable and
 * time-boxed, and one failed step never stops the rest. The digest lists findings new since the last night.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FindingV1 } from '../contracts/index.ts';
import { readFindings, writeFindings } from '../modes/index.ts';

export const NIGHTLY_DIR = join('.kaas-qa', 'nightly');
const STATE_FILE = join(NIGHTLY_DIR, 'state.json');
export const DEFAULT_TIMEOUT_MS = 30 * 60_000;

export type StepStatus = 'ok' | 'failed' | 'timeout' | 'skipped';

export interface StepContext {
  signal: AbortSignal;
}

export interface Step {
  name: string;
  /** Skipped steps are recorded, not run. */
  skip?: boolean;
  /** Why it is skipped, shown in the digest. */
  skipReason?: string;
  timeoutMs?: number;
  /** Returns a short note, or nothing. Throws when the step fails. */
  run(ctx: StepContext): Promise<string | void>;
}

export interface StepResult {
  name: string;
  status: StepStatus;
  duration_ms: number;
  note?: string;
}

export interface Digest {
  date: string;
  started_at: string;
  ended_at: string;
  steps: StepResult[];
  /** Open findings whose fingerprint was not seen on an earlier night. */
  new_findings: FindingV1[];
  ok: boolean;
}

export interface NightlyOptions {
  cwd: string;
  steps: Step[];
  now?: () => Date;
  defaultTimeoutMs?: number;
}

async function runStep(s: Step, fallbackMs: number, now: () => Date): Promise<StepResult> {
  if (s.skip) return { name: s.name, status: 'skipped', duration_ms: 0, ...(s.skipReason ? { note: s.skipReason } : {}) };
  const t0 = now().getTime();
  const ms = s.timeoutMs ?? fallbackMs;
  const ac = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      ac.abort();
      resolve('timeout');
    }, ms);
  });
  try {
    const r = await Promise.race([Promise.resolve().then(() => s.run({ signal: ac.signal })), timeout]);
    const duration_ms = now().getTime() - t0;
    if (r === 'timeout') return { name: s.name, status: 'timeout', duration_ms, note: `stopped after ${ms} ms` };
    return { name: s.name, status: 'ok', duration_ms, ...(r ? { note: r } : {}) };
  } catch (e) {
    return { name: s.name, status: 'failed', duration_ms: now().getTime() - t0, note: e instanceof Error ? e.message : 'the step failed' };
  } finally {
    clearTimeout(timer);
  }
}

function loadSeen(cwd: string): Set<string> {
  const p = join(cwd, STATE_FILE);
  if (!existsSync(p)) return new Set();
  try {
    const v = JSON.parse(readFileSync(p, 'utf8')) as { seen?: unknown };
    return new Set(Array.isArray(v.seen) ? v.seen.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

/** Runs the steps in order and writes `.kaas-qa/nightly/<date>.json`. A step that throws or times out is recorded and the next one runs. */
export async function runNightly(o: NightlyOptions): Promise<{ digest: Digest; path: string }> {
  const now = o.now ?? (() => new Date());
  const started = now();
  const steps: StepResult[] = [];
  for (const s of o.steps) steps.push(await runStep(s, o.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS, now));
  const seen = loadSeen(o.cwd);
  const open = readFindings(o.cwd).filter((f) => (f.status ?? 'open') === 'open');
  const fresh = new Map<string, FindingV1>();
  for (const f of open) if (!seen.has(f.fingerprint) && !fresh.has(f.fingerprint)) fresh.set(f.fingerprint, f);
  const date = started.toISOString().slice(0, 10);
  const digest: Digest = {
    date,
    started_at: started.toISOString(),
    ended_at: now().toISOString(),
    steps,
    new_findings: [...fresh.values()],
    ok: steps.every((s) => s.status === 'ok' || s.status === 'skipped'),
  };
  mkdirSync(join(o.cwd, NIGHTLY_DIR), { recursive: true });
  const path = join(o.cwd, NIGHTLY_DIR, `${date}.json`);
  writeFileSync(path, JSON.stringify(digest, null, 2) + '\n');
  writeFileSync(join(o.cwd, STATE_FILE), JSON.stringify({ seen: [...new Set([...seen, ...open.map((f) => f.fingerprint)])].sort() }, null, 2) + '\n');
  return { digest, path };
}

export { writeFindings };
export { defaultSteps, loadNightlyConfig, type NightlyConfig } from './steps.ts';
