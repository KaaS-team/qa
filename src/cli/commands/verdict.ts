/** kaas-qa verdict: compute the PR verdict for the flows a diff reaches, from local tests and the latest run. Owned by Q5. */
import { parseArgs } from 'node:util';
import { computeVerdict } from '../ops/verdict.ts';
import { defineCommand } from '../types.ts';

const USAGE =
  'usage: kaas-qa verdict --base <ref> [--head <ref>] --repo <owner/name> --number <n> [--tests <dir>] [--run <run.json>] [--knowledge <file>] [--out <file>] [--json]';

export default defineCommand({
  name: 'verdict',
  summary: 'Compute the PR verdict for the flows a diff reaches.',
  owner: 'Q5',
  usage: USAGE,
  async run(ctx) {
    let args;
    try {
      args = parseArgs({
        args: ctx.argv,
        options: {
          base: { type: 'string' },
          head: { type: 'string' },
          repo: { type: 'string' },
          number: { type: 'string' },
          tests: { type: 'string' },
          run: { type: 'string' },
          knowledge: { type: 'string' },
          out: { type: 'string' },
          json: { type: 'boolean' },
        },
      }).values;
    } catch (e) {
      ctx.err(`${(e as Error).message}\n${USAGE}`);
      return 2;
    }
    const repo = args.repo ?? process.env['GITHUB_REPOSITORY'];
    if (!args.base || !repo || !args.number) {
      ctx.err(USAGE);
      return 2;
    }
    try {
      const { verdict } = computeVerdict({
        cwd: ctx.cwd,
        base: args.base,
        head: args.head,
        repo,
        number: Number(args.number),
        testsDir: args.tests,
        runPath: args.run,
        knowledgePath: args.knowledge,
        outPath: args.out,
      });
      if (args.json) ctx.out(JSON.stringify(verdict, null, 2));
      else {
        ctx.out(`${verdict.verdict}: ${verdict.reasons.map((r) => r.message).join(' ')}`);
        if (verdict.for_agent.repro_command) ctx.out(`repro: ${verdict.for_agent.repro_command}`);
      }
      return verdict.verdict === 'fail' ? 1 : 0;
    } catch (e) {
      ctx.err(`kaas-qa verdict: ${(e as Error).message}`);
      return 1;
    }
  },
});
