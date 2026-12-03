/** Test data for compile: finds a test's data.json and resolves every `{{data.set.key}}` and `(data: set.key)` it uses. */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { listDataRefs, resolveDataSet, type TestDataConfig } from '../auth-data/index.ts';
import type { TestV1 } from '../contracts/index.ts';

export const DATA_FILE = 'data.json';

/** The nearest data.json from the test's folder up to cwd, then `qa/data.json`. Undefined when there is none. */
export function findDataFile(cwd: string, testSource: string): string | undefined {
  const root = resolve(cwd);
  let dir = dirname(resolve(root, testSource));
  for (;;) {
    const p = join(dir, DATA_FILE);
    if (existsSync(p)) return p;
    if (dir === root || !dir.startsWith(root) || dirname(dir) === dir) break;
    dir = dirname(dir);
  }
  const fallback = join(root, 'qa', DATA_FILE);
  return existsSync(fallback) ? fallback : undefined;
}

export function loadDataConfig(path: string, cwd: string): TestDataConfig {
  let cfg: unknown;
  try {
    cfg = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error(`${relative(cwd, path)} is not valid JSON.`);
  }
  const sets = (cfg as { sets?: unknown }).sets;
  if (!sets || typeof sets !== 'object') throw new Error(`${relative(cwd, path)} has no "sets" object.`);
  return cfg as TestDataConfig;
}

/** Every data reference a test makes, as `set.key`: `{{data.set.key}}` in any step or expectation, then `(data: set.key)`. */
export function testDataRefs(test: TestV1): string[] {
  const text = [...test.steps.map((s) => s.text), ...test.expectations, ...test.preconditions].join('\n');
  return [...new Set([...listDataRefs(text), ...test.data_refs])];
}

/** The values a test's data references resolve to. A reference that does not resolve is an error, never a blank. */
export function resolveTestData(test: TestV1, cfg: TestDataConfig | undefined, env?: string): Record<string, string> {
  const refs = testDataRefs(test);
  if (refs.length === 0) return {};
  if (!cfg) throw new Error(`${test.source} uses test data (${refs.join(', ')}) but no ${DATA_FILE} was found next to it or in qa/.`);
  const out: Record<string, string> = {};
  for (const ref of refs) {
    const [set, key, ...rest] = ref.split('.');
    if (!set || !key || rest.length > 0) throw new Error(`${test.source}: data reference "${ref}" must be set.key.`);
    let value: string | undefined;
    try {
      value = resolveDataSet(cfg, set, env)[key];
    } catch (e) {
      throw new Error(`${test.source}: ${(e as Error).message}`);
    }
    if (value === undefined) throw new Error(`${test.source}: data set "${set}" has no key "${key}".`);
    out[ref] = value;
  }
  return out;
}
