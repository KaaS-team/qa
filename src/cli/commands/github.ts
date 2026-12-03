/** kaas-qa github: post a stored run to GitHub, as one PR comment (WQ4) or as a check run on a commit (Q6). */
import { parseArgs } from 'node:util';
import { defineCommand } from '../types.ts';

// Top level on purpose: tsc 5.9 does not rewrite `.ts` in an `import()` inside an object-literal
// method, so the built bin could not find the module (test/built-bin.test.ts).
const mcpWorkspace = () => import('../../mcp/workspace.ts');
const githubComment = () => import('../../github/index.ts');

const USAGE = [
  'usage: kaas-qa github comment --run <id> --repo <owner/name> --pr <n> [--details <url>]',
  '       kaas-qa github check --run <id> --repo <owner/name> --sha <commit> [--details <url>]',
].join('\n');

export default defineCommand({
  name: 'github',
  summary: 'Post a run to GitHub: one PR comment edited in place, or a check run on a commit.',
  owner: 'WQ4',
  usage: USAGE,
  mcpExempt: 'posts with the GITHUB_TOKEN of a CI job; agents read the same run through the runs tools',
  async run(ctx) {
    let args;
    try {
      args = parseArgs({
        args: ctx.argv,
        allowPositionals: true,
        options: { run: { type: 'string' }, repo: { type: 'string' }, pr: { type: 'string' }, sha: { type: 'string' }, details: { type: 'string' } },
      });
    } catch (e) {
      ctx.err(`${(e as Error).message}\n${USAGE}`);
      return 2;
    }
    const v = args.values;
    const sub = args.positionals.join(' ');
    const repo = v.repo ?? process.env['GITHUB_REPOSITORY'];
    const pr = Number(v.pr);
    const sha = v.sha ?? process.env['GITHUB_SHA'];
    const ok = sub === 'comment' ? Number.isInteger(pr) && pr > 0 : sub === 'check' ? !!sha : false;
    if (!ok || !v.run || !repo) {
      ctx.err(USAGE);
      return 2;
    }
    const token = process.env['GITHUB_TOKEN'];
    if (!token) {
      ctx.err(`kaas-qa github: set GITHUB_TOKEN to a token that can write ${sub === 'check' ? 'checks' : 'pull request comments'}.`);
      return 1;
    }
    try {
      const { getRun, setWorkspace } = await mcpWorkspace();
      const { postRunCheck, postRunComment } = await githubComment();
      setWorkspace(ctx.cwd);
      const run = getRun(v.run);
      if (!run) {
        ctx.err(`kaas-qa github: no run ${v.run} in this project.`);
        return 1;
      }
      const apiUrl = process.env['GITHUB_API_URL'];
      if (sub === 'check') {
        const posted = await postRunCheck(run, { repo, sha: sha!, token, apiUrl }, { detailsUrl: v.details });
        ctx.out(`Posted check run ${posted.conclusion ?? 'in progress'} ${posted.url}`);
        return 0;
      }
      const posted = await postRunComment(run, { repo, pr, token, apiUrl }, { detailsUrl: v.details });
      ctx.out(`${posted.updated ? 'Updated' : 'Posted'} ${posted.url}`);
      return 0;
    } catch (e) {
      ctx.err(`kaas-qa github: ${(e as Error).message}`);
      return 1;
    }
  },
});
