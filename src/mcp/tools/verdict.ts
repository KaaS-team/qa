/** MCP tool verdict: the agent-facing twin of `kaas-qa verdict`. Owned by Q9 with Q5. */
import { join } from 'node:path';
import { computeVerdict } from '../../cli/ops/verdict.ts';
import { STATE_DIR } from '../../runner/run.ts';
import { defineTool, str, ToolInputError } from '../types.ts';
import { gitRef, safeId, workspace } from '../workspace.ts';

export default defineTool({
  name: 'verdict',
  description:
    'Compute the PR verdict for the flows a diff reaches, from the tests under qa/ and the latest run (or the named one). Returns verdict.v1 with repro steps for a coding agent. Posts nothing.',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      base: { type: 'string', description: 'Base git ref, for example origin/main.' },
      head: { type: 'string', description: 'Head git ref. Defaults to HEAD.' },
      repo: { type: 'string', description: 'owner/name.' },
      number: { type: 'integer', minimum: 1, description: 'Pull request number.' },
      run: { type: 'string', description: 'Run id. Defaults to the newest run.' },
    },
    required: ['base', 'repo', 'number'],
    additionalProperties: false,
  },
  async handler(input) {
    const base = gitRef(input, 'base', true) as string;
    const head = gitRef(input, 'head', false);
    const run = typeof input['run'] === 'string' && input['run'] ? safeId(input['run'], 'run id') : undefined;
    try {
      return computeVerdict({
        cwd: workspace(),
        base,
        head,
        repo: str(input, 'repo'),
        number: Number(input['number']),
        runPath: run ? join(STATE_DIR, 'runs', `${run}.json`) : undefined,
      }).verdict;
    } catch (e) {
      const m = (e as Error).message;
      throw new ToolInputError(m.startsWith('Command failed') ? 'git could not compare base and head. Check that both refs exist here.' : m);
    }
  },
});
