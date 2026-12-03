/** Compile: stored recordings to plain Playwright specs, with each test's data.json and email steps applied. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import type { TestV1 } from '../contracts/index.ts';
import { recordingPath } from '../runner/run.ts';
import { specFileName } from '../runner/spec.ts';
import type { Recording } from '../runner/types.ts';
import { findDataFile, loadDataConfig } from './data.ts';
import { compileTestSpec } from './spec.ts';

export { findDataFile, loadDataConfig, resolveTestData, testDataRefs } from './data.ts';
export { compileTestSpec, EMAIL_HELPER, INBOX_ENV, parseEmailStep } from './spec.ts';

export interface CompileTestsOptions {
  cwd: string;
  outDir: string;
  env?: string;
}

/** Writes one spec per test from its passing recording. Throws when a test has no recording. Returns repo-relative paths. */
export function compileTests(tests: TestV1[], o: CompileTestsOptions): string[] {
  const configs = new Map<string, ReturnType<typeof loadDataConfig>>();
  return tests.map((t) => {
    const p = recordingPath(o.cwd, t.id);
    if (!existsSync(p)) throw new Error(`No passing run recorded for ${t.id}. Run it first: kaas-qa run ${t.source} --url <base>`);
    const rec = JSON.parse(readFileSync(p, 'utf8')) as Recording;
    const dataFile = findDataFile(o.cwd, t.source);
    let data = dataFile ? configs.get(dataFile) : undefined;
    if (dataFile && !data) {
      data = loadDataConfig(dataFile, o.cwd);
      configs.set(dataFile, data);
    }
    const file = join(resolve(o.cwd, o.outDir), specFileName(t.id));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, compileTestSpec(t, rec, { data, env: o.env }));
    return relative(o.cwd, file);
  });
}
