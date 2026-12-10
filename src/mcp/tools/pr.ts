/** MCP tool pr: the agent-facing twin of `kaas-qa pr`. Owned by Q9 with Q5. */
import { join } from 'node:path';
import { runPr } from '../../pr/index.ts';
import { STATE_DIR } from '../../runner/run.ts';
import { defineTool, str, ToolInputError } from '../types.ts';
import { gitRef, safeId, workspace } from '../workspace.ts';

export default defineTool({
  name: 'pr',
  description: 'Verdict for the flows a pull request reaches. Returns verdict.v1 with repro steps for a coding agent.',
  inputSchema: {
    type: 'object',
    properties: {
      base: { type: 'string' },
      head: { type: 'string' },
      url: { type: 'string' },
      repo: { type: 'string' },
      number: { type: 'integer' },
      run: { type: 'string', description: 'Run id. Defaults to the newest run.' },
    },
    required: ['base', 'url', 'repo', 'number'],
    additionalProperties: false,
  },
  async handler(input) {
    const run = typeof input['run'] === 'string' && input['run'] ? safeId(input['run'], 'run id') : undefined;
    const base = gitRef(input, 'base', true) as string;
    const head = gitRef(input, 'head', false) ?? 'HEAD';
    let r;
    try {
      r = await runPr({
        cwd: workspace(),
        base,
        head,
        url: str(input, 'url'),
        repo: str(input, 'repo'),
        number: Number(input['number']),
        runPath: run ? join(STATE_DIR, 'runs', `${run}.json`) : undefined,
      });
    } catch (e) {
      // Same message as the verdict tool: a bad ref or a folder with no git is the caller's to fix.
      if (/^(Command failed|git could not compare)/.test((e as Error).message)) throw new ToolInputError('git could not compare base and head. Check that both refs exist here.');
      throw e;
    }
    return r.verdict;
  },
});
