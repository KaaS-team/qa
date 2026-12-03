/** The real FireFn: run a schedule's tests from `qa/` against its URL, stored as a `schedule` run. */
import { join, relative } from 'node:path';
import type { RunV1, TestV1 } from '../contracts/index.ts';
import { writeJson } from '../mcp/workspace.ts';
import { findTests, modelFromConfig, runTests, STATE_DIR, type RunOptions } from '../runner/run.ts';
import { alertMonitor } from '../tracker/index.ts';
import type { AlertFn, FireFn, Schedule } from './tick.ts';

/** The tests a schedule names, in its order. An empty list means every test. */
export function pickTests(all: TestV1[], s: Pick<Schedule, 'id' | 'tests'>): TestV1[] {
  if (!s.tests.length) return all;
  const byId = new Map(all.map((t) => [t.id, t]));
  const picked = s.tests.map((id) => byId.get(id)).filter((t): t is TestV1 => !!t);
  if (!picked.length) throw new Error(`None of the tests in schedule ${s.id} exist in qa/.`);
  return picked;
}

/** Builds a FireFn. `launch` and `model` default to Playwright and the configured model. */
export function runnerFire(root: string, deps: Partial<Pick<RunOptions, 'launch' | 'model' | 'now'>> = {}): FireFn {
  return async (s): Promise<RunV1> => {
    const tests = pickTests(findTests(['qa'], root), s);
    const launch = deps.launch ?? (await import('../runner/playwright-driver.ts')).launchDriver;
    const { run } = await runTests(tests, { cwd: root, baseUrl: s.target_url, model: deps.model ?? modelFromConfig(root), launch, now: deps.now });
    const scheduled: RunV1 = { ...run, trigger: 'schedule' };
    writeJson(join(root, STATE_DIR, 'runs', `${run.id}.json`), scheduled);
    return scheduled;
  };
}

/** The real AlertFn: a dry run that writes the planned issue, unless `file` is set. */
export function trackerAlert(root: string, o: { file?: boolean } = {}): AlertFn {
  return async (s, run) => {
    const a = await alertMonitor(root, s, run, { dryRun: !o.file });
    if (a.filed) return `${a.filed.duplicate ? 'already filed' : 'filed'} ${a.filed.id} ${a.filed.url}`;
    return `dry run: would file "${a.title}", planned issue in ${relative(root, a.path ?? '')}`;
  };
}
