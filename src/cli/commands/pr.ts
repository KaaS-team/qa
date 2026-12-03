/** kaas-qa pr: verdict for the flows a pull request reaches, posted as a check. Owned by Q5. */
import { parseArgs } from 'node:util';
import { runPr } from '../../pr/index.ts';
import { defineCommand } from '../types.ts';

const USAGE = 'usage: kaas-qa pr --base <ref> --head <ref> --url <preview> --repo <owner/name> --number <n> [--post github|gitlab]';

export default defineCommand({
  name: 'pr',
  summary: 'Verdict for the flows a pull request reaches, posted as a check.',
  owner: 'Q5',
  usage: USAGE,
  async run(ctx) {
    let args;
    try {
      args = parseArgs({
        args: ctx.argv,
        options: {
          base: { type: 'string' },
          head: { type: 'string', default: 'HEAD' },
          url: { type: 'string' },
          repo: { type: 'string' },
          number: { type: 'string' },
          tests: { type: 'string' },
          knowledge: { type: 'string' },
          run: { type: 'string' },
          evidence: { type: 'string' },
          out: { type: 'string' },
          post: { type: 'string', default: 'none' },
          'gitlab-project': { type: 'string' },
        },
      }).values;
    } catch (e) {
      ctx.err(`kaas-qa pr: ${(e as Error).message}`);
      ctx.err(USAGE);
      return 1;
    }
    const repo = args.repo ?? process.env['GITHUB_REPOSITORY'];
    const number = Number(args.number);
    if (!args.base || !args.url || !repo || !Number.isInteger(number) || number < 1) {
      ctx.err(USAGE);
      return 1;
    }
    if (!['none', 'github', 'gitlab'].includes(args.post)) {
      ctx.err('kaas-qa pr: --post must be github, gitlab or none.');
      return 1;
    }
    try {
      const r = await runPr({
        cwd: ctx.cwd,
        base: args.base,
        head: args.head,
        url: args.url,
        repo,
        number,
        testsDir: args.tests,
        knowledgePath: args.knowledge,
        runPath: args.run,
        evidenceDir: args.evidence,
        outPath: args.out,
        post: args.post as 'none' | 'github' | 'gitlab',
        token: process.env['GITHUB_TOKEN'] ?? process.env['GITLAB_TOKEN'],
        gitlabProject: args['gitlab-project'],
      });
      ctx.out(`${r.verdict.verdict}: ${r.verdict.reasons.map((x) => x.message).join(' ')}`);
      return r.verdict.verdict === 'fail' ? 1 : 0;
    } catch (e) {
      ctx.err(`kaas-qa pr: ${(e as Error).message}`);
      return 1;
    }
  },
});
