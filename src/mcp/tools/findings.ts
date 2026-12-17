/** MCP tool findings: the problems every testing mode found, from one store. Read scope. */
import { readFindings } from '../../modes/index.ts';
import { defineTool } from '../types.ts';
import { safeId, workspace } from '../workspace.ts';

export default defineTool({
  name: 'findings',
  description: 'List findings from every testing mode (web, mobile, API, load, visual, a11y, security, LLM evals, voice), optionally for one run or mode.',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      run_id: { type: 'string' },
      mode: { enum: ['web', 'mobile', 'api', 'load', 'visual', 'a11y', 'security', 'llm-eval', 'voice'] },
      open_only: { type: 'boolean' },
    },
    additionalProperties: false,
  },
  async handler(input) {
    const run = typeof input['run_id'] === 'string' ? safeId(input['run_id'], 'run_id') : undefined;
    let list = readFindings(workspace(), run);
    if (typeof input['mode'] === 'string') list = list.filter((f) => f.mode === input['mode']);
    if (input['open_only'] === true) list = list.filter((f) => (f.status ?? 'open') === 'open');
    return { findings: list };
  },
});
