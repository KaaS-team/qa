/** kaas-qa run: run tests against a target URL, live or from the replay cache. Owned by Q1. */
import { parseArgs } from 'node:util';
import { defineCommand } from '../types.ts';

const USAGE = 'usage: kaas-qa run <file|dir>... --url <base> [--compile] [--out <dir>] [--env <name>]';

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
        options: { url: { type: 'string' }, compile: { type: 'boolean' }, out: { type: 'string' }, env: { type: 'string' } },
      });
    } catch (e) {
      ctx.err(`${(e as Error).message}\n${USAGE}`);
      return 2;
    }
    const { url, compile, out, env } = args.values;
    if (!url || !/^https?:\/\//.test(url) || args.positionals.length === 0) {
      ctx.err(USAGE);
      return 2;
    }
    try {
      const { DEFAULT_SPEC_DIR, findTests, modelFromConfig, runTests } = await import('../../runner/run.ts');
      const { launchDriver } = await import('../../runner/playwright-driver.ts');
      const tests = findTests(args.positionals, ctx.cwd);
      const result = await runTests(tests, {
        cwd: ctx.cwd,
        baseUrl: url,
        model: modelFromConfig(ctx.cwd),
        launch: launchDriver,
        ...(compile || out ? { compileTo: out ?? DEFAULT_SPEC_DIR } : {}),
        ...(env ? { env } : {}),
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
