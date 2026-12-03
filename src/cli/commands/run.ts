/** kaas-qa run: run tests against a target URL, live or from the replay cache. Owned by Q1, `--cache` by Q6. */
import { parseArgs } from 'node:util';
import { CACHE_MODES, isCacheMode, type CacheMode } from '../../replay/index.ts';
import { defineCommand } from '../types.ts';

// Top level on purpose: tsc 5.9 does not rewrite `.ts` in an `import()` inside an object-literal
// method, so the built bin could not find the module (test/built-bin.test.ts).
const runnerRun = () => import('../../runner/run.ts');
const playwrightDriver = () => import('../../runner/playwright-driver.ts');

const USAGE = `usage: kaas-qa run <file|dir>... --url <base> [--cache ${CACHE_MODES.join('|')}] [--compile] [--out <dir>] [--env <name>]`;

export interface RunArgs {
  paths: string[];
  url: string;
  /** Absent means `cache_mode` in the config file, else live. */
  cacheMode?: CacheMode;
  /** Where to write compiled specs, when asked. */
  compileTo?: string;
  /** Environment whose test data overrides apply. */
  env?: string;
}

/** Parses `run` arguments, or returns the usage error to print. */
export function parseRunArgs(argv: string[]): RunArgs | { error: string } {
  let args;
  try {
    args = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { url: { type: 'string' }, cache: { type: 'string' }, compile: { type: 'boolean' }, out: { type: 'string' }, env: { type: 'string' } },
    });
  } catch (e) {
    return { error: `${(e as Error).message}\n${USAGE}` };
  }
  const { url, cache, compile, out, env } = args.values;
  if (!url || !/^https?:\/\//.test(url) || args.positionals.length === 0) return { error: USAGE };
  if (cache !== undefined && !isCacheMode(cache)) return { error: `--cache must be one of ${CACHE_MODES.join(', ')}.\n${USAGE}` };
  return { paths: args.positionals, url, ...(cache ? { cacheMode: cache } : {}), ...(compile || out ? { compileTo: out ?? '' } : {}), ...(env ? { env } : {}) };
}

export default defineCommand({
  name: 'run',
  summary: 'Run tests against a target URL, live or from the replay cache.',
  owner: 'Q1',
  usage: USAGE,
  async run(ctx) {
    const a = parseRunArgs(ctx.argv);
    if ('error' in a) {
      ctx.err(a.error);
      return 2;
    }
    try {
      const { DEFAULT_SPEC_DIR, findTests, modelFromConfig, runTests } = await runnerRun();
      const { launchDriver } = await playwrightDriver();
      const tests = findTests(a.paths, ctx.cwd);
      const result = await runTests(tests, {
        cwd: ctx.cwd,
        baseUrl: a.url,
        model: modelFromConfig(ctx.cwd),
        launch: launchDriver,
        ...(a.cacheMode ? { cacheMode: a.cacheMode } : {}),
        ...(a.compileTo !== undefined ? { compileTo: a.compileTo || DEFAULT_SPEC_DIR } : {}),
        ...(a.env ? { env: a.env } : {}),
      });
      for (const c of result.run.cases) ctx.out(`${c.status.padEnd(7)} ${c.test_id}`);
      for (const m of result.messages) ctx.err(m);
      for (const s of result.specs) ctx.out(`wrote ${s}`);
      return result.blocking.length === 0 ? 0 : 1;
    } catch (e) {
      ctx.err((e as Error).message);
      return 1;
    }
  },
});
