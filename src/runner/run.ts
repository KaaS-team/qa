/**
 * Orchestrates a run: find tests, then for each one replay its recording (healing drifted locators) or drive it
 * with the model through the replay cache, retry a failure once to classify flakes, and write masked per-step
 * evidence, run.v1 and recordings.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import {
  INBOX_ENV, inboxFromConfig, linkPattern, openLatestEmailLink, parseEmailLinkStep, resolveRecipient, secretRefs,
  type InboxConfig, type InboxProvider, type TestDataConfig, type WaitOptions,
} from '../auth-data/index.ts';
import { findDataFile, loadDataConfig, resolveTestData, testDataRefs } from '../compile/data.ts';
import { compileTestSpec, dataActionCode } from '../compile/spec.ts';
import { validate, type RunV1, type TestV1 } from '../contracts/index.ts';
import { blocksRun, isQuarantined, loadLedger, recordOutcome, saveLedger, writeHealArtifacts, type HealPatch, type Outcome } from '../heal/index.ts';
import { isTracing, withTracing, type ObserveConfig } from '../observe/index.ts';
import { loadRules, type RedactRules } from '../redact/index.ts';
import { ReplayCache, type CacheMode } from '../replay/index.ts';
import { runTest } from './agent.ts';
import { Masker, StepEvidence } from './evidence.ts';
import { parseQaMarkdown } from './markdown.ts';
import type { ModelClient } from './model.ts';
import { ClaudeCliModelClient } from './model-claude-cli.ts';
import { configuredModelClient, type ModelConfig } from './model-configured.ts';
import { canReplay, replayRecording } from './replay.ts';
import { specFileName } from './spec.ts';
import type { Driver, EmailLinkAction, Recording } from './types.ts';

export const STATE_DIR = '.kaas-qa';
export const CONFIG_FILE = 'kaas-qa.config.json';
export const DEFAULT_SPEC_DIR = 'qa/specs';

export interface Config {
  model?: ModelConfig;
  /** Redact rules on top of the defaults: selectors to mask, patterns, keys. */
  redact?: unknown;
  /** live (default), replay or strict. */
  cache_mode?: CacheMode;
  /** Where email steps read mail. Without it, KAAS_QA_MAILPIT_URL names a Mailpit inbox. */
  inbox?: InboxConfig;
  /** Langfuse tracing of every model call. Off when absent. */
  observe?: ObserveConfig;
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
  const config = loadConfig(cwd);
  const m = config.model;
  const base = !m || !m.provider || m.provider === 'claude-cli' ? new ClaudeCliModelClient() : configuredModelClient(m, cwd);
  let rules: RedactRules | undefined;
  try {
    rules = loadRules(config.redact);
  } catch {
    rules = undefined;
  }
  return withTracing(base, config.observe, cwd, rules);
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

/** The data.json of a test that reads data or email. Other tests never open one. */
function dataConfig(cwd: string, test: TestV1): TestDataConfig | undefined {
  if (testDataRefs(test).length === 0 && !test.steps.some((s) => parseEmailLinkStep(s.text))) return undefined;
  const path = findDataFile(cwd, test.source);
  return path ? loadDataConfig(path, cwd) : undefined;
}

/** The Playwright spec of a recording, with the test's data and email steps applied. */
export function renderSpec(cwd: string, test: TestV1, rec: Recording, env?: string): string {
  return compileTestSpec(test, rec, { data: dataConfig(cwd, test), env, secretKeys: loadRules(loadConfig(cwd).redact).keys });
}

export function writeSpec(cwd: string, outDir: string, test: TestV1, rec: Recording, env?: string): string {
  const file = join(resolve(cwd, outDir), specFileName(test.id));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, renderSpec(cwd, test, rec, env));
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
  /** Environment whose data.json overrides apply, for example `staging`. */
  env?: string;
  /** Defaults to the `inbox` block of the config file, else Mailpit at KAAS_QA_MAILPIT_URL. */
  inbox?: InboxProvider;
  inboxWait?: WaitOptions;
  /** The id of a run record the caller owns. Evidence is stored under it and no record is written here. */
  runId?: string;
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
    id: o.runId ?? `run-${started.toISOString().replace(/\D/g, '').slice(0, 14)}`,
    trigger: 'manual',
    target_url: o.baseUrl,
    commit: headCommit(o.cwd),
    cache_mode: mode,
    started_at: started.toISOString(),
    cases: [],
  };
  if (isTracing(o.model)) run.trace_id = o.model.setContext({ runId: run.id });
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
      if (o.compileTo) specs.push(writeSpec(o.cwd, o.compileTo, test, result.recording, o.env));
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
  if (o.runId === undefined) {
    const p = join(o.cwd, STATE_DIR, 'runs', `${run.id}.json`);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, JSON.stringify(run, null, 2) + '\n');
  }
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
  if (isTracing(o.model)) o.model.setContext({ runId, testId: test.id });
  const masker = new Masker(rules);
  const mask = (t: string) => masker.text(t);
  const model = cachedModel(cache, test.id, o.model.id);
  const healModel = cachedModel(healCache, test.id, o.model.id);
  const specPath = join(o.compileTo ?? DEFAULT_SPEC_DIR, specFileName(test.id));
  const stored = storedRecording(o.cwd, test);
  let evidence = new StepEvidence(masker, now);
  const launch = async () => {
    const d = await o.launch(o.baseUrl);
    d.observe?.(evidence);
    return d;
  };
  let driver: Driver | undefined;
  let out: Omit<Attempt, 'evidence' | 'noModel'> = { status: 'error', heals: [] };
  try {
    const data = dataConfig(o.cwd, test);
    const values = resolveTestData(test, data, o.env);
    const secrets = secretRefs(Object.keys(values), rules.keys);
    masker.add([...secrets].map((ref) => values[ref] as string));
    const email = async (a: EmailLinkAction, page: Driver) => {
      const inbox = o.inbox ?? inboxFromConfig(loadConfig(o.cwd).inbox);
      if (!inbox) throw new Error(`This step reads email. Add "inbox" to ${CONFIG_FILE} or set ${INBOX_ENV}.`);
      const to = resolveRecipient(a.to, data, o.env, values).address;
      await openLatestEmailLink(inbox, { to, linkMatch: linkPattern(a.link), wait: o.inboxWait }, async (link) => {
        masker.add(linkSecrets(link));
        await page.perform({ action: 'goto', path: link });
      });
    };
    const render = {
      spec: (rec: Recording) => compileTestSpec(test, rec, { data, env: o.env, secretKeys: rules.keys }),
      line: (a: Parameters<typeof dataActionCode>[0]) => dataActionCode(a, values, secrets),
    };
    // A function: the observer must be the evidence of the attempt in progress.
    const testData = { values, secrets, baseUrl: o.baseUrl };
    const hooks = (page: Driver) => ({ mask, observer: evidence, data: testData, email: (a: EmailLinkAction) => email(a, page) });
    driver = await launch();
    let replayed = false;
    if (stored && canReplay(driver)) {
      const r = await replayRecording(stored, driver, { ...hooks(driver), model: healModel, specPath, render });
      if (r.status === 'passed') {
        out = { status: 'passed', recording: r.recording, heals: r.heals };
        replayed = true;
      } else {
        // The recording no longer fits the app and could not be healed. Drive it with the model from a fresh page.
        await driver.close();
        driver = undefined;
        evidence = new StepEvidence(masker, now);
        driver = await launch();
      }
    }
    if (!replayed) {
      const r = await runTest(test, driver, model, hooks(driver));
      out = { status: r.status, recording: r.recording, heals: [], ...(r.message ? { message: r.message } : {}) };
    }
  } catch (e) {
    out = { status: 'error', heals: [], message: (e as Error).message };
  } finally {
    await driver?.close();
  }
  // A failure reason can quote the page, so it is masked like everything else the run writes or prints.
  if (out.message) {
    out.message = mask(out.message);
    evidence.fail(out.message);
  }
  const dir = evidenceDir(o.cwd, runId, test.id);
  const recording = out.recording ?? { test_id: test.id, source: test.source, title: test.title, steps: [] };
  const index = evidence.write(dir, runId, recording);
  return { ...out, noModel: model.misses === 0 && healModel.misses === 0, evidence: index };
}

/** The values inside an emailed link that act as credentials, so they are scrubbed from what the run writes. */
function linkSecrets(link: string): string[] {
  try {
    const url = new URL(link);
    return [link, ...[...url.searchParams.values()].filter((v) => v.length >= 8), ...url.pathname.split('/').filter((p) => p.length >= 16)];
  } catch {
    return [link];
  }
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
  const want = [...test.steps, ...test.expectations.map((text) => ({ text, data_ref: undefined }))];
  const same = want.every((w, i) => {
    const have = rec.steps[i];
    if (!have || have.text !== w.text || have.data_ref !== w.data_ref) return false;
    // A recording made before email steps were run as such has clicks where the inbox read belongs.
    return !(have.kind === 'step' && parseEmailLinkStep(have.text)) || have.actions.some((a) => a.action === 'email_link');
  });
  return same && want.length === rec.steps.length ? rec : undefined;
}

function headCommit(cwd: string): string {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return '0000000';
  }
}
