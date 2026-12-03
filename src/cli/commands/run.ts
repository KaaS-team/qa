/** kaas-qa run: run tests against a target URL, live or from the replay cache. Owned by Q1. */
import { parseArgs } from 'node:util';
import { defineCommand } from '../types.ts';

// Top level on purpose: tsc 5.9 does not rewrite `.ts` in an `import()` inside an object-literal
// method, so the built bin could not find the module (test/built-bin.test.ts).
const runnerRun = () => import('../../runner/run.ts');
const playwrightDriver = () => import('../../runner/playwright-driver.ts');

const USAGE = 'usage: kaas-qa run <file|dir>... --url <base> [--compile] [--out <dir>]';

export default defineCommand({
  name: 'run',
  summary: 'Run tests against a target URL, live or from the replay cache.',
  owner: 'Q1',
  async run(ctx) {
    let args;
    try {
      args = parseArgs({
        args: ctx.argv,
        allowPositionals: true,
        options: { url: { type: 'string' }, compile: { type: 'boolean' }, out: { type: 'string' } },
      });
    } catch (e) {
      ctx.err(`${(e as Error).message}\n${USAGE}`);
      return 2;
    }
    const { url, compile, out } = args.values;
    if (!url || !/^https?:\/\//.test(url) || args.positionals.length === 0) {
      ctx.err(USAGE);
      return 2;
    }
    try {
      const { DEFAULT_SPEC_DIR, findTests, modelFromConfig, runTests } = await runnerRun();
      const { launchDriver } = await playwrightDriver();
      const tests = findTests(args.positionals, ctx.cwd);
      const result = await runTests(tests, {
        cwd: ctx.cwd,
        baseUrl: url,
        model: modelFromConfig(ctx.cwd),
        launch: launchDriver,
        ...(compile || out ? { compileTo: out ?? DEFAULT_SPEC_DIR } : {}),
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
