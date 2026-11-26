/** Orchestrates a run: find tests, drive each with the model, write run.v1 and recordings. */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { validate, type RunV1, type TestV1 } from '../contracts/index.ts';
import { runTest } from './agent.ts';
import { parseQaMarkdown } from './markdown.ts';
import type { ModelClient } from './model.ts';
import { ClaudeCliModelClient } from './model-claude-cli.ts';
import { configuredModelClient, type ModelConfig } from './model-configured.ts';
import { compileSpec, specFileName } from './spec.ts';
import type { Driver, Recording } from './types.ts';

export const STATE_DIR = '.kaas-qa';
export const CONFIG_FILE = 'kaas-qa.config.json';
export const DEFAULT_SPEC_DIR = 'qa/specs';

export interface Config {
  model?: ModelConfig;
}

export function loadConfig(cwd: string): Config {
  const path = join(cwd, CONFIG_FILE);
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Config;
  } catch {
    throw new Error(`${CONFIG_FILE} is not valid JSON.`);
  }
}

export function modelFromConfig(cwd: string): ModelClient {
  const m = loadConfig(cwd).model;
  if (!m || !m.provider || m.provider === 'claude-cli') return new ClaudeCliModelClient();
  return configuredModelClient(m, cwd);
}

/** Finds `*.qa.md` files under each path, or the file itself. Sorted for stable runs. */
export function findTests(paths: string[], cwd: string): TestV1[] {
  const files: string[] = [];
  const walk = (p: string) => {
    if (statSync(p).isDirectory()) for (const f of readdirSync(p).sort()) walk(join(p, f));
    else if (p.endsWith('.qa.md')) files.push(p);
  };
  for (const p of paths) {
    const abs = resolve(cwd, p);
    if (!existsSync(abs)) throw new Error(`${p} does not exist.`);
    walk(abs);
  }
  if (files.length === 0) throw new Error('No *.qa.md tests found.');
  return files.map((f) => parseQaMarkdown(readFileSync(f, 'utf8'), relative(cwd, f)));
}

export const recordingPath = (cwd: string, testId: string) => join(cwd, STATE_DIR, 'recordings', `${testId}.json`);

export function writeSpec(cwd: string, outDir: string, rec: Recording): string {
  const file = join(resolve(cwd, outDir), specFileName(rec.test_id));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, compileSpec(rec));
  return relative(cwd, file);
}

export interface RunOptions {
  cwd: string;
  baseUrl: string;
  model: ModelClient;
  launch: (baseUrl: string) => Promise<Driver>;
  /** Folder for generated specs. Absent means do not compile. */
  compileTo?: string;
  now?: () => Date;
}

export interface RunOutput {
  run: RunV1;
  messages: string[];
  specs: string[];
}

export async function runTests(tests: TestV1[], o: RunOptions): Promise<RunOutput> {
  const now = o.now ?? (() => new Date());
  const started = now();
  const run: RunV1 = {
    schema: 'run.v1',
    id: `run-${started.toISOString().replace(/\D/g, '').slice(0, 14)}`,
    trigger: 'manual',
    target_url: o.baseUrl,
    commit: headCommit(o.cwd),
    cache_mode: 'live',
    started_at: started.toISOString(),
    cases: [],
  };
  const messages: string[] = [];
  const specs: string[] = [];
  for (const test of tests) {
    const t0 = Date.now();
    let driver: Driver | undefined;
    let status: 'passed' | 'failed' | 'error' = 'error';
    try {
      driver = await o.launch(o.baseUrl);
      const result = await runTest(test, driver, o.model);
      status = result.status;
      if (result.message) messages.push(`${test.id}: ${result.message}`);
      if (result.status === 'passed') {
        const p = recordingPath(o.cwd, test.id);
        mkdirSync(dirname(p), { recursive: true });
        writeFileSync(p, JSON.stringify(result.recording, null, 2) + '\n');
        if (o.compileTo) specs.push(writeSpec(o.cwd, o.compileTo, result.recording));
      }
    } catch (e) {
      messages.push(`${test.id}: ${(e as Error).message}`);
    } finally {
      await driver?.close();
    }
    run.cases.push({ test_id: test.id, status, duration_ms: Date.now() - t0, cache_hit: false });
  }
  run.ended_at = now().toISOString();
  const errors = validate('run.v1', run);
  if (errors.length > 0) throw new Error(`Internal error: run record invalid: ${errors.join('; ')}`);
  const p = join(o.cwd, STATE_DIR, 'runs', `${run.id}.json`);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(run, null, 2) + '\n');
  return { run, messages, specs };
}

function headCommit(cwd: string): string {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return '0000000';
  }
}

/** Compiles stored recordings for these tests. Throws when a test has no passing recording. */
export function compileTests(tests: TestV1[], cwd: string, outDir: string): string[] {
  return tests.map((t) => {
    const p = recordingPath(cwd, t.id);
    if (!existsSync(p)) throw new Error(`No passing run recorded for ${t.id}. Run it first: kaas-qa run ${t.source} --url <base>`);
    return writeSpec(cwd, outDir, JSON.parse(readFileSync(p, 'utf8')) as Recording);
  });
}
