/** kaas-qa github: post a stored run's results to a GitHub pull request as one comment. Owned by WQ4. */
import { parseArgs } from 'node:util';
import { defineCommand } from '../types.ts';

// Top level on purpose: tsc 5.9 does not rewrite `.ts` in an `import()` inside an object-literal
// method, so the built bin could not find the module (test/built-bin.test.ts).
const mcpWorkspace = () => import('../../mcp/workspace.ts');
const githubComment = () => import('../../github/index.ts');

const USAGE = 'usage: kaas-qa github comment --run <id> --repo <owner/name> --pr <n> [--details <url>]';

export default defineCommand({
  name: 'github',
  summary: 'Post a run to a GitHub pull request as one comment, edited in place on later runs.',
  owner: 'WQ4',
  mcpExempt: 'posts with the GITHUB_TOKEN of a CI job; agents read the same run through the runs tools',
  async run(ctx) {
    let args;
    try {
      args = parseArgs({
        args: ctx.argv,
        allowPositionals: true,
        options: { run: { type: 'string' }, repo: { type: 'string' }, pr: { type: 'string' }, details: { type: 'string' } },
      });
    } catch (e) {
      ctx.err(`${(e as Error).message}\n${USAGE}`);
      return 2;
    }
    const v = args.values;
    const repo = v.repo ?? process.env['GITHUB_REPOSITORY'];
    const pr = Number(v.pr);
    if (args.positionals.join(' ') !== 'comment' || !v.run || !repo || !Number.isInteger(pr) || pr < 1) {
      ctx.err(USAGE);
      return 2;
    }
    const token = process.env['GITHUB_TOKEN'];
    if (!token) {
      ctx.err('kaas-qa github: set GITHUB_TOKEN to a token that can write pull request comments.');
      return 1;
    }
    try {
      const { getRun, setWorkspace } = await mcpWorkspace();
      const { postRunComment } = await githubComment();
      setWorkspace(ctx.cwd);
      const run = getRun(v.run);
      if (!run) {
        ctx.err(`kaas-qa github: no run ${v.run} in this project.`);
        return 1;
      }
      const posted = await postRunComment(run, { repo, pr, token, apiUrl: process.env['GITHUB_API_URL'] }, { detailsUrl: v.details });
      ctx.out(`${posted.updated ? 'Updated' : 'Posted'} ${posted.url}`);
      return 0;
    } catch (e) {
      ctx.err(`kaas-qa github: ${(e as Error).message}`);
      return 1;
    }
  },
});
