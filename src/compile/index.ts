/** Compile: stored recordings to plain Playwright specs, with each test's data.json and email steps applied. */
import { existsSync, readFileSync } from 'node:fs';
import type { TestV1 } from '../contracts/index.ts';
import { recordingPath, writeSpec } from '../runner/run.ts';
import type { Recording } from '../runner/types.ts';

export { findDataFile, loadDataConfig, resolveTestData, testDataRefs } from './data.ts';
export { compileTestSpec, EMAIL_HELPER, INBOX_ENV, parseEmailStep, SECRET_FIELD_HELPER } from './spec.ts';

export interface CompileTestsOptions {
  cwd: string;
  outDir: string;
  env?: string;
}

/** Writes one spec per test from its passing recording. Throws when a test has no recording. Returns repo-relative paths. */
export function compileTests(tests: TestV1[], o: CompileTestsOptions): string[] {
  return tests.map((t) => {
    const p = recordingPath(o.cwd, t.id);
    if (!existsSync(p)) throw new Error(`No passing run recorded for ${t.id}. Run it first: kaas-qa run ${t.source} --url <base>`);
    return writeSpec(o.cwd, o.outDir, t, JSON.parse(readFileSync(p, 'utf8')) as Recording, o.env);
  });
}
