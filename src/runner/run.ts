/**
 * Orchestrates a run: find tests, then for each one replay its recording (healing drifted locators) or drive it
 * with the model through the replay cache, retry a failure once to classify flakes, and write masked per-step
 * evidence, run.v1 and recordings.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { validate, type RunV1, type TestV1 } from '../contracts/index.ts';
import { blocksRun, isQuarantined, loadLedger, recordOutcome, saveLedger, writeHealArtifacts, type HealPatch, type Outcome } from '../heal/index.ts';
import { loadRules, type RedactRules } from '../redact/index.ts';
import { ReplayCache, type CacheMode } from '../replay/index.ts';
import { runTest } from './agent.ts';
import { Masker, StepEvidence } from './evidence.ts';
import { parseQaMarkdown } from './markdown.ts';
import type { ModelClient } from './model.ts';
import { ClaudeCliModelClient } from './model-claude-cli.ts';
import { configuredModelClient, type ModelConfig } from './model-configured.ts';
import { canReplay, replayRecording } from './replay.ts';
import { compileSpec, specFileName } from './spec.ts';
import type { Driver, Recording } from './types.ts';

export const STATE_DIR = '.kaas-qa';
export const CONFIG_FILE = 'kaas-qa.config.json';
export const DEFAULT_SPEC_DIR = 'qa/specs';

export interface Config {
  model?: ModelConfig;
  /** Redact rules on top of the defaults: selectors to mask, patterns, keys. */
  redact?: unknown;
  /** live (default), replay or strict. */
  cache_mode?: CacheMode;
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
  /** Defaults to `cache_mode` in the config file, else live. */
  cacheMode?: CacheMode;
  /** Defaults to the `redact` rules in the config file over the built-in ones. */
  redact?: RedactRules;
  now?: () => Date;
}

export interface RunOutput {
  run: RunV1;
  messages: string[];
  specs: string[];
  /** Tests whose failure fails the run. A quarantined flaky test is not here. */
  blocking: string[];
}

export const evidenceDir = (cwd: string, runId: string, testId: string) =>
  join(cwd, STATE_DIR, 'evidence', runId, testId.replace(/[^A-Za-z0-9._-]/g, '_'));
export const ledgerPath = (cwd: string) => join(cwd, STATE_DIR, 'flaky.json');

interface Attempt {
  status: 'passed' | 'failed' | 'error';
  message?: string;
  recording?: Recording;
  heals: HealPatch[];
  /** True when the attempt made no model calls. */
  noModel: boolean;
  evidence: string;
}

export async function runTests(tests: TestV1[], o: RunOptions): Promise<RunOutput> {
  const now = o.now ?? (() => new Date());
  const config = loadConfig(o.cwd);
  const rules = o.redact ?? loadRules(config.redact);
  const mode: CacheMode = o.cacheMode ?? config.cache_mode ?? 'live';
  const started = now();
  const run: RunV1 = {
    schema: 'run.v1',
    id: `run-${started.toISOString().replace(/\D/g, '').slice(0, 14)}`,
    trigger: 'manual',
    target_url: o.baseUrl,
    commit: headCommit(o.cwd),
    cache_mode: mode,
    started_at: started.toISOString(),
    cases: [],
  };
  const cacheDir = join(o.cwd, STATE_DIR, 'cache');
  const cache = new ReplayCache({ mode, model: o.model, dir: cacheDir });
  const healCache = new ReplayCache({ mode, model: o.model, dir: join(cacheDir, 'heal') });
  const messages: string[] = [];
  const specs: string[] = [];
  const blocking: string[] = [];
  let ledger = loadLedger(ledgerPath(o.cwd));

  for (const test of tests) {
    const t0 = Date.now();
    const attempt = () => runOne(test, o, run.id, rules, cache, healCache, now);
    let result = await attempt();
    let outcome: Outcome = 'pass';
    if (result.status !== 'passed') {
      const first = result;
      result = await attempt();
      outcome = result.status === 'passed' ? 'flip' : 'fail';
      if (outcome === 'flip') messages.push(`${test.id}: flaky. It failed, then passed on retry. First failure: ${first.message ?? first.status}`);
    }
    ledger = recordOutcome(ledger, test.id, outcome, now().toISOString());
    if (outcome === 'fail') {
      if (result.message) messages.push(`${test.id}: ${result.message}`);
      if (blocksRun(ledger, test.id, outcome)) blocking.push(test.id);
      else messages.push(`${test.id}: quarantined as flaky, so this failure does not fail the run.`);
    } else if (isQuarantined(ledger, test.id) && outcome === 'flip') {
      messages.push(`${test.id}: quarantined as flaky after repeated flips.`);
    }
    if (result.status === 'passed' && result.recording) {
      const p = recordingPath(o.cwd, test.id);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, JSON.stringify(result.recording, null, 2) + '\n');
      if (o.compileTo) specs.push(writeSpec(o.cwd, o.compileTo, result.recording));
      if (result.heals.length > 0) {
        const dir = join(o.cwd, STATE_DIR, 'heal', test.id);
        const patch = mergeHeals(result.heals);
        const { patchFile } = writeHealArtifacts(dir, patch);
        messages.push(`${test.id}: healed ${result.heals.length} locator(s). Review ${relative(o.cwd, patchFile)}`);
      }
    }
    run.cases.push({
      test_id: test.id,
      status: result.status,
      duration_ms: Date.now() - t0,
      cache_hit: result.noModel,
      evidence_ref: relative(o.cwd, result.evidence),
    });
  }
  mkdirSync(join(o.cwd, STATE_DIR), { recursive: true });
  saveLedger(ledgerPath(o.cwd), ledger);
  run.ended_at = now().toISOString();
  const errors = validate('run.v1', run);
  if (errors.length > 0) throw new Error(`Internal error: run record invalid: ${errors.join('; ')}`);
  const p = join(o.cwd, STATE_DIR, 'runs', `${run.id}.json`);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(run, null, 2) + '\n');
  return { run, messages, specs, blocking };
}

/** Several heals in one test become one patch: the diffs and the reasons join. */
function mergeHeals(heals: HealPatch[]): HealPatch {
  const first = heals[0] as HealPatch;
  if (heals.length === 1) return first;
  return {
    ...first,
    specDiff: heals.map((h) => h.specDiff).join(''),
    prBody: heals.map((h) => h.prBody).join('\n'),
  };
}

/** A ModelClient that answers through the replay cache, one numbered decision at a time. */
function cachedModel(cache: ReplayCache, testId: string, id: string): ModelClient & { hits: number; misses: number } {
  let step = 0;
  const client = {
    id,
    hits: 0,
    misses: 0,
    async complete(request: Parameters<ModelClient['complete']>[0]) {
      const d = await cache.decide({ testId, step: step++, snapshot: request.prompt }, request);
      if (d.hit) client.hits += 1;
      else client.misses += 1;
      return { text: d.text };
    },
  };
  return client;
}

async function runOne(
  test: TestV1,
  o: RunOptions,
  runId: string,
  rules: RedactRules,
  cache: ReplayCache,
  healCache: ReplayCache,
  now: () => Date,
): Promise<Attempt> {
  const masker = new Masker(rules);
  const mask = (t: string) => masker.text(t);
  const model = cachedModel(cache, test.id, o.model.id);
  const healModel = cachedModel(healCache, test.id, o.model.id);
  const specPath = join(o.compileTo ?? DEFAULT_SPEC_DIR, specFileName(test.id));
  const stored = storedRecording(o.cwd, test);
  let evidence = new StepEvidence(masker, now);
  let driver: Driver | undefined;
  let out: Omit<Attempt, 'evidence' | 'noModel'> = { status: 'error', heals: [] };
  try {
    driver = await o.launch(o.baseUrl);
    let replayed = false;
    if (stored && canReplay(driver)) {
      const r = await replayRecording(stored, driver, { model: healModel, specPath, mask, observer: evidence });
      if (r.status === 'passed') {
        out = { status: 'passed', recording: r.recording, heals: r.heals };
        replayed = true;
      } else {
        // The recording no longer fits the app and could not be healed. Drive it with the model from a fresh page.
        await driver.close();
        driver = undefined;
        driver = await o.launch(o.baseUrl);
        evidence = new StepEvidence(masker, now);
      }
    }
    if (!replayed) {
      const r = await runTest(test, driver, model, { mask, observer: evidence });
      out = { status: r.status, recording: r.recording, heals: [], ...(r.message ? { message: r.message } : {}) };
    }
  } catch (e) {
    out = { status: 'error', heals: [], message: (e as Error).message };
  } finally {
    await driver?.close();
  }
  if (out.message) evidence.fail(out.message);
  const dir = evidenceDir(o.cwd, runId, test.id);
  const recording = out.recording ?? { test_id: test.id, source: test.source, title: test.title, steps: [] };
  const index = evidence.write(dir, runId, recording);
  return { ...out, noModel: model.misses === 0 && healModel.misses === 0, evidence: index };
}

/** The stored recording, when it was made from this version of the test. */
function storedRecording(cwd: string, test: TestV1): Recording | undefined {
  const p = recordingPath(cwd, test.id);
  if (!existsSync(p)) return undefined;
  let rec: Recording;
  try {
    rec = JSON.parse(readFileSync(p, 'utf8')) as Recording;
  } catch {
    return undefined;
  }
  const want = [...test.steps.map((s) => s.text), ...test.expectations];
  const have = rec.steps.map((s) => s.text);
  return want.length === have.length && want.every((t, i) => t === have[i]) ? rec : undefined;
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
