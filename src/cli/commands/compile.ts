/** kaas-qa compile: compile markdown tests into plain Playwright specs, with test data and email steps. Owned by Q1. */
import { parseArgs } from 'node:util';
import { defineCommand } from '../types.ts';

// Top level on purpose: tsc 5.9 does not rewrite `.ts` in an `import()` inside an object-literal
// method, so the built bin could not find the module (test/built-bin.test.ts).
const runnerRun = () => import('../../runner/run.ts');
const compiler = () => import('../../compile/index.ts');

const USAGE = 'usage: kaas-qa compile <file|dir>... [--out <dir>] [--env <name>]';

export default defineCommand({
  name: 'compile',
  summary: 'Compile markdown tests into plain Playwright specs.',
  owner: 'Q1',
  usage: USAGE,
  async run(ctx) {
    let args;
    try {
      args = parseArgs({ args: ctx.argv, allowPositionals: true, options: { out: { type: 'string' }, env: { type: 'string' } } });
    } catch (e) {
      ctx.err(`${(e as Error).message}\n${USAGE}`);
      return 2;
    }
    if (args.positionals.length === 0) {
      ctx.err(USAGE);
      return 2;
    }
    try {
      const { DEFAULT_SPEC_DIR, findTests } = await runnerRun();
      const { compileTests } = await compiler();
      const files = compileTests(findTests(args.positionals, ctx.cwd), {
        cwd: ctx.cwd,
        outDir: args.values.out ?? DEFAULT_SPEC_DIR,
        env: args.values.env,
      });
      for (const f of files) ctx.out(`wrote ${f}`);
      return 0;
    } catch (e) {
      ctx.err((e as Error).message);
      return 1;
    }
  },
});
