/** Q2 replay cache: records model decisions per step so CI replays them with no model calls. */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ModelClient, ModelRequest } from '../runner/model.ts';
import type { RunV1 } from '../contracts/index.ts';

export type CacheMode = RunV1['cache_mode'];
/** The run.v1 `cache_mode` enum; a test pins it to the schema. */
export const CACHE_MODES: readonly CacheMode[] = ['live', 'replay', 'strict'];
export const isCacheMode = (v: unknown): v is CacheMode => CACHE_MODES.includes(v as CacheMode);
export const DEFAULT_CACHE_DIR = '.kaas-qa/cache';

/** Identifies one decision: which test, which step, and what the page looked like. */
export interface DecisionKey {
  testId: string;
  step: number;
  /** The relevant snapshot of the page for this step. Only its hash is stored. */
  snapshot: string;
}

export interface CacheEntry {
  step: number;
  snapshot_hash: string;
  response: string;
}

export interface CacheFile {
  schema: 'replay-cache.v1';
  test_id: string;
  entries: CacheEntry[];
}

export interface Decision {
  text: string;
  /** True when the answer came from the cache. */
  hit: boolean;
}

/** Thrown in strict mode when a decision is not in the cache. Safe to show to customers. */
export class CacheMissError extends Error {
  readonly testId: string;
  readonly step: number;
  constructor(testId: string, step: number) {
    super(`Replay cache miss for test "${testId}" at step ${step}. Run in replay or live mode and commit the cache.`);
    this.name = 'CacheMissError';
    this.testId = testId;
    this.step = step;
  }
}

export function hashSnapshot(snapshot: string): string {
  return createHash('sha256').update(snapshot).digest('hex').slice(0, 16);
}

/** A test id becomes a file name, so keep it to safe characters. */
function fileFor(dir: string, testId: string): string {
  return join(dir, `${testId.replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
}

export interface ReplayOptions {
  mode: CacheMode;
  model: ModelClient;
  /** Defaults to `.kaas-qa/cache` in the current directory. */
  dir?: string;
}

/**
 * Wraps a ModelClient. live: always call the model and write the cache. replay: use the cache,
 * call the model on a miss and write it. strict: use the cache, throw CacheMissError on a miss.
 */
export class ReplayCache {
  readonly mode: CacheMode;
  readonly dir: string;
  private readonly model: ModelClient;
  private readonly files = new Map<string, CacheFile>();
  private calls = 0;

  constructor(options: ReplayOptions) {
    this.mode = options.mode;
    this.model = options.model;
    this.dir = options.dir ?? DEFAULT_CACHE_DIR;
  }

  /** How many times the model was called through this cache. */
  get modelCalls(): number {
    return this.calls;
  }

  async decide(key: DecisionKey, request: ModelRequest): Promise<Decision> {
    const hash = hashSnapshot(key.snapshot);
    if (this.mode !== 'live') {
      const hit = this.load(key.testId).entries.find((e) => e.step === key.step && e.snapshot_hash === hash);
      if (hit) return { text: hit.response, hit: true };
      if (this.mode === 'strict') throw new CacheMissError(key.testId, key.step);
    }
    this.calls += 1;
    const { text } = await this.model.complete(request);
    this.store(key.testId, { step: key.step, snapshot_hash: hash, response: text });
    return { text, hit: false };
  }

  private load(testId: string): CacheFile {
    let file = this.files.get(testId);
    if (file) return file;
    const path = fileFor(this.dir, testId);
    file = existsSync(path)
      ? (JSON.parse(readFileSync(path, 'utf8')) as CacheFile)
      : { schema: 'replay-cache.v1', test_id: testId, entries: [] };
    this.files.set(testId, file);
    return file;
  }

  private store(testId: string, entry: CacheEntry): void {
    const file = this.load(testId);
    // A changed snapshot replaces the old decision for that step, so the file stays small.
    file.entries = file.entries.filter((e) => e.step !== entry.step);
    file.entries.push(entry);
    file.entries.sort((a, b) => a.step - b.step);
    mkdirSync(this.dir, { recursive: true });
    const path = fileFor(this.dir, testId);
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(file, null, 2)}\n`);
    renameSync(tmp, path);
  }
}
