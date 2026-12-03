/** Runs started over MCP: one background job per run, tracked so it can be read and cancelled. */
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { RunV1, TestV1 } from '../contracts/index.ts';
import type { ModelClient } from '../runner/model.ts';
import type { CacheMode } from '../replay/index.ts';
import { findTests, loadConfig, modelFromConfig, runTests, STATE_DIR } from '../runner/run.ts';
import type { Driver } from '../runner/types.ts';
import { ToolInputError } from './types.ts';
import { getRun, nextId, readCollection, readRunMessages, runMessagesPath, saveRun, workspace, writeCollection, writeJson } from './workspace.ts';

export interface RunDeps {
  model: () => ModelClient;
  launch: (baseUrl: string) => Promise<Driver>;
}

let deps: RunDeps | undefined;
/** Tests and the demo inject a recorded model and a driver here. */
export const setRunDeps = (d: RunDeps | undefined): void => {
  deps = d;
};

async function resolveDeps(): Promise<RunDeps> {
  if (deps) return deps;
  const { launchDriver } = await import('../runner/playwright-driver.ts');
  return { model: () => modelFromConfig(workspace()), launch: launchDriver };
}

export interface Issue {
  id: string;
  title: string;
  status: 'open' | 'fixed' | 'wont-fix';
  test_id?: string;
  run_id?: string;
  /** What broke, in plain words. */
  summary: string;
  comments: string[];
  created_at: string;
}

const cancelled = new Set<string>();
const active = new Map<string, Promise<void>>();

export const isActive = (id: string): boolean => active.has(id);
/** Resolves when the job for a run has finished. For tests and the demo. */
export const waitForRun = async (id: string): Promise<void> => {
  await active.get(id);
};

export function selectTests(ids: string[] | undefined, dir = 'qa'): TestV1[] {
  const all = findTests([dir], workspace());
  if (!ids || ids.length === 0) return all;
  const missing = ids.filter((i) => !all.some((t) => t.id === i));
  if (missing.length) throw new ToolInputError(`Unknown test: ${missing.join(', ')}.`);
  return all.filter((t) => ids.includes(t.id));
}

/** `cacheMode` absent means `cache_mode` in the config file, else live, as for `kaas-qa run`. */
export async function startRun(opts: { url: string; tests?: string[]; dir?: string; rerunOf?: string; cacheMode?: CacheMode }): Promise<RunV1> {
  if (!/^https?:\/\//.test(opts.url)) throw new ToolInputError('url must start with http:// or https://.');
  let tests: TestV1[];
  try {
    tests = selectTests(opts.tests, opts.dir);
  } catch (e) {
    if (e instanceof ToolInputError) throw e;
    throw new ToolInputError('No tests found. Add *.qa.md files under qa/.');
  }
  const started = new Date();
  const id = `run-${started.toISOString().replace(/\D/g, '').slice(0, 17)}`;
  const run: RunV1 = {
    schema: 'run.v1',
    id,
    trigger: 'mcp',
    target_url: opts.url,
    commit: '0000000',
    cache_mode: opts.cacheMode ?? loadConfig(workspace()).cache_mode ?? 'live',
    started_at: started.toISOString(),
    cases: tests.map((t) => ({ test_id: t.id, status: 'queued' as const })),
  };
  saveRun(run);
  const job = execute(run, tests).finally(() => active.delete(id));
  active.set(id, job);
  return run;
}

async function execute(run: RunV1, tests: TestV1[]): Promise<void> {
  const d = await resolveDeps();
  const cwd = workspace();
  const messages: Record<string, string> = {};
  try {
    for (const [i, test] of tests.entries()) {
      if (cancelled.has(run.id)) {
        for (const c of run.cases.slice(i)) c.status = 'skipped';
        break;
      }
      run.cases[i]!.status = 'running';
      saveRun(run);
      let status: RunV1['cases'][number]['status'] = 'error';
      let duration = 0;
      let hit = false;
      try {
        const out = await runTests([test], { cwd, baseUrl: run.target_url, model: d.model(), launch: d.launch, cacheMode: run.cache_mode });
        // runTests writes its own record under its own id; ours is the one MCP clients read.
        rmSync(join(cwd, STATE_DIR, 'runs', `${out.run.id}.json`), { force: true });
        const c = out.run.cases[0];
        status = c?.status ?? 'error';
        duration = c?.duration_ms ?? 0;
        hit = c?.cache_hit ?? false;
        run.commit = out.run.commit;
        if (out.messages[0]) messages[test.id] = out.messages[0];
      } catch (e) {
        messages[test.id] = (e as Error).message;
      }
      Object.assign(run.cases[i]!, { status, duration_ms: duration, cache_hit: hit });
      saveRun(run);
    }
  } finally {
    run.ended_at = new Date().toISOString();
    saveRun(run);
    writeJson(runMessagesPath(run.id), messages);
    cancelled.delete(run.id);
    recordIssues(run, messages);
  }
}

/** Opens one issue per failed or errored case, once per test while an issue for it is still open. */
function recordIssues(run: RunV1, messages: Record<string, string>): void {
  const issues = readCollection<Issue>('issues');
  for (const c of run.cases) {
    if (c.status === 'passed') {
      for (const i of issues) if (i.test_id === c.test_id && i.status === 'open') i.status = 'fixed';
    } else if (c.status === 'failed' || c.status === 'error') {
      const open = issues.find((i) => i.test_id === c.test_id && i.status === 'open');
      const summary = messages[c.test_id] ?? `The case ended as ${c.status}.`;
      if (open) {
        open.run_id = run.id;
        open.summary = summary;
      } else {
        issues.push({
          id: nextId('issue', issues),
          title: `${c.test_id} ${c.status}`,
          status: 'open',
          test_id: c.test_id,
          run_id: run.id,
          summary,
          comments: [],
          created_at: new Date().toISOString(),
        });
      }
    }
  }
  writeCollection('issues', issues);
}

export function cancelRun(id: string): RunV1 {
  const run = getRun(id);
  if (!run) throw new ToolInputError('No such run.');
  if (!isActive(id)) throw new ToolInputError('That run has already finished.');
  cancelled.add(id);
  return run;
}

export async function rerun(id: string, only?: 'failed'): Promise<RunV1> {
  const prev = getRun(id);
  if (!prev) throw new ToolInputError('No such run.');
  const ids = prev.cases.filter((c) => only !== 'failed' || c.status === 'failed' || c.status === 'error').map((c) => c.test_id);
  if (ids.length === 0) throw new ToolInputError('That run has no failed cases to rerun.');
  return startRun({ url: prev.target_url, tests: ids, rerunOf: id });
}

export const caseMessage = (runId: string, testId: string): string | undefined => readRunMessages(runId)[testId];
export const hasMessages = (runId: string): boolean => existsSync(runMessagesPath(runId));
