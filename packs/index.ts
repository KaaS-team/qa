/** Q13 packs: ready-made plain-English test packs for ecommerce, SaaS and fintech, each with a fixture app and evals. */
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { TestDataConfig } from '../src/auth-data/index.ts';
import type { TestV1 } from '../src/contracts/index.ts';
import { parseQaMarkdown } from '../src/runner/markdown.ts';
import type { Action, EvalCase } from './eval.ts';
import type { RunningFixture } from './server.ts';

export type { EvalCase, EvalStep } from './eval.ts';
export { runEval } from './eval.ts';

export const PACK_NAMES = ['ecommerce', 'saas', 'fintech'] as const;
export type PackName = (typeof PACK_NAMES)[number];

export interface Pack {
  name: PackName;
  tests: TestV1[];
  data: TestDataConfig;
  evals: EvalCase[];
}

const here = new URL('./', import.meta.url).pathname;

/** Read a pack from disk: its .qa.md tests, data config and evals. Test sources are repo-relative `packs/...` paths. */
export function loadPack(name: PackName): Pack {
  const dir = join(here, name);
  const files = (sub: string, ext: string) => (existsSync(join(dir, sub)) ? readdirSync(join(dir, sub)).filter((f) => f.endsWith(ext)).sort() : []);
  return {
    name,
    tests: files('tests', '.qa.md').map((f) => parseQaMarkdown(readFileSync(join(dir, 'tests', f), 'utf8'), `packs/${name}/tests/${f}`)),
    data: JSON.parse(readFileSync(join(dir, 'data.json'), 'utf8')) as TestDataConfig,
    evals: files('evals', '.json').map((f) => JSON.parse(readFileSync(join(dir, 'evals', f), 'utf8')) as EvalCase),
  };
}

/** Start a pack's fixture app on a free local port. */
export async function startPackFixture(name: PackName): Promise<RunningFixture> {
  const mod = (await import(`./${name}/fixture/app.ts`)) as { startFixture: () => Promise<RunningFixture> };
  return mod.startFixture();
}

/** Custom eval actions a pack's fixture provides, such as a virtual passkey authenticator. */
export async function packActions(name: PackName): Promise<Record<string, Action>> {
  const mod = (await import(`./${name}/fixture/app.ts`)) as { actions?: Record<string, Action> };
  return mod.actions ?? {};
}
