/**
 * Runs stored schedules. One tick reads `.kaas-qa/schedules.json`, finds each enabled schedule whose
 * cron fell between the last tick and now, and fires it. Missed minutes collapse into one run, so a
 * host that slept does not replay a backlog. The clock and the runner are injected for tests.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RunV1 } from '../contracts/index.ts';
import type { Schedule } from '../dashboard/data.ts';
import { nextRun } from '../dashboard/pages/schedules-cron.ts';
import { writeJson } from '../mcp/workspace.ts';
import { STATE_DIR } from '../runner/run.ts';

export type { Schedule };

/** Fires one schedule and returns its run, or throws. */
export type FireFn = (s: Schedule) => Promise<RunV1>;

export interface TickState {
  /** ISO time of the last tick. */
  last_tick?: string;
  /** Schedule id to the ISO time it last fired. */
  fired: Record<string, string>;
  /** Monitor id to the run that opened its current failure. Cleared when the monitor passes again. */
  failing: Record<string, string>;
}

export interface Fired {
  schedule: string;
  run?: string;
  ok: boolean;
  /** Short reason when the run could not start. */
  error?: string;
  /** One line about the alert a monitor raised on its first failure. */
  alert?: string;
}

/** Raises a monitor's alert for a failed run and returns one line about it, or throws. */
export type AlertFn = (s: Schedule, run: RunV1) => Promise<string>;

export const schedulesPath = (root: string) => join(root, STATE_DIR, 'schedules.json');
export const statePath = (root: string) => join(root, STATE_DIR, 'schedule-state.json');

function readJson(path: string): unknown {
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

export function loadSchedules(root: string): Schedule[] {
  const v = readJson(schedulesPath(root));
  if (!Array.isArray(v)) return [];
  return v
    .filter((s): s is Schedule => !!s && typeof s.id === 'string' && typeof s.cron === 'string' && typeof s.target_url === 'string')
    .map((s) => ({ ...s, tests: Array.isArray(s.tests) ? s.tests : [], enabled: s.enabled !== false }));
}

export function loadState(root: string): TickState {
  const v = readJson(statePath(root));
  const r = v && typeof v === 'object' ? (v as Partial<TickState>) : {};
  const rec = (v: unknown) => (v && typeof v === 'object' ? { ...(v as Record<string, string>) } : {});
  return { last_tick: typeof r.last_tick === 'string' ? r.last_tick : undefined, fired: rec(r.fired), failing: rec(r.failing) };
}

/** Enabled schedules with a cron minute in (since, now]. */
export function dueSchedules(schedules: Schedule[], since: Date, now: Date): Schedule[] {
  return schedules.filter((s) => {
    if (!s.enabled) return false;
    const next = nextRun(s.cron, since);
    return !!next && next.getTime() <= now.getTime();
  });
}

export interface TickOptions {
  root: string;
  now: Date;
  fire: FireFn;
  /** Called once per failure streak of a monitor, on its first failed run. */
  alert?: AlertFn;
}

/** A monitor alerts on the first failed run after a pass; later failures in the same streak stay quiet. */
async function monitorAlert(s: Schedule, run: RunV1, ok: boolean, state: TickState, alert: AlertFn | undefined): Promise<string | undefined> {
  if (s.kind !== 'monitor') return undefined;
  if (ok) {
    delete state.failing[s.id];
    return undefined;
  }
  if (state.failing[s.id] || !alert) return undefined;
  try {
    const line = await alert(s, run);
    state.failing[s.id] = run.id;
    return line;
  } catch (e) {
    // Not marked failing, so the next failed run tries again.
    return `alert not raised: ${e instanceof Error ? e.message : 'failed'}`;
  }
}

/**
 * One pass. With no earlier tick, it looks back one minute, so the first tick fires what is due in
 * the current minute and nothing older.
 */
export async function tick(o: TickOptions): Promise<Fired[]> {
  const state = loadState(o.root);
  const lastTick = state.last_tick ? new Date(state.last_tick) : undefined;
  const since = lastTick && !Number.isNaN(lastTick.getTime()) && lastTick < o.now ? lastTick : new Date(o.now.getTime() - 60_000);
  const out: Fired[] = [];
  for (const s of dueSchedules(loadSchedules(o.root), since, o.now)) {
    try {
      const run = await o.fire(s);
      const ok = run.cases.every((c) => c.status === 'passed' || c.status === 'skipped');
      const alert = await monitorAlert(s, run, ok, state, o.alert);
      out.push({ schedule: s.id, run: run.id, ok, ...(alert ? { alert } : {}) });
    } catch (e) {
      out.push({ schedule: s.id, ok: false, error: e instanceof Error ? e.message : 'the run did not start' });
    }
    state.fired[s.id] = o.now.toISOString();
  }
  state.last_tick = o.now.toISOString();
  writeJson(statePath(o.root), state);
  return out;
}

export interface Clock {
  now(): Date;
  /** Resolves after `ms`. A fake clock advances time instead of waiting. */
  sleep(ms: number): Promise<void>;
}

export const systemClock: Clock = {
  now: () => new Date(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

export interface WatchOptions extends Omit<TickOptions, 'now'> {
  clock?: Clock;
  /** Stop after this many ticks. Absent runs until `signal` aborts. */
  ticks?: number;
  signal?: AbortSignal;
  onTick?: (fired: Fired[], at: Date) => void;
}

/** Ticks at the top of every minute until stopped. */
export async function watch(o: WatchOptions): Promise<void> {
  const clock = o.clock ?? systemClock;
  for (let n = 0; o.ticks === undefined || n < o.ticks; n++) {
    if (o.signal?.aborted) return;
    const at = clock.now();
    const fired = await tick({ root: o.root, now: at, fire: o.fire, alert: o.alert });
    o.onTick?.(fired, at);
    const now = clock.now();
    await clock.sleep(60_000 - (now.getTime() % 60_000));
  }
}
