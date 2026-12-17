/** kaas-qa ci: detect pull request or schedule from the GitHub env, run that plan, post results. Owned by A13. */
import { parseArgs } from 'node:util';
import { defineCommand } from '../types.ts';

// Top level on purpose: tsc 5.9 does not rewrite `.ts` in an `import()` inside an object-literal
// method, so the built bin could not find the module (test/built-bin.test.ts).
const ci = () => import('../../ci/index.ts');

const USAGE = 'usage: kaas-qa ci [--url <preview>] [--no-post]';

export default defineCommand({
  name: 'ci',
  summary: 'In GitHub Actions, run the pull request verdict or the due schedules, and post the result.',
  owner: 'A13',
  usage: USAGE,
  mcpExempt: 'reads the GITHUB_* env of a CI job and posts with its token; agents use the pr and schedule tools',
  async run(ctx) {
    let args;
    try {
      args = parseArgs({ args: ctx.argv, options: { url: { type: 'string' }, 'no-post': { type: 'boolean' } } }).values;
    } catch (e) {
      ctx.err(`${(e as Error).message}\n${USAGE}`);
      return 2;
    }
    try {
      const { runCi } = await ci();
      const r = await runCi({ cwd: ctx.cwd, env: process.env, ...(args.url ? { url: args.url } : {}), ...(args['no-post'] ? { post: false } : {}) });
      for (const l of r.lines) ctx.out(l);
      return r.ok ? 0 : 1;
    } catch (e) {
      ctx.err(`kaas-qa ci: ${(e as Error).message}`);
      return 1;
    }
  },
});
