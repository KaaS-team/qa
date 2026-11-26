/** MCP tool runs-get: one run with its cases and, for failures, what broke. Read scope. */
import { defineTool, str, ToolInputError } from '../types.ts';
import { detailRun } from '../view.ts';
import { getRun } from '../workspace.ts';

export default defineTool({
  name: 'runs-get',
  description: 'Get one run: status, every case, and for each failed case what broke and how to see the evidence.',
  scope: 'read',
  inputSchema: { type: 'object', properties: { run_id: { type: 'string' } }, required: ['run_id'], additionalProperties: false },
  async handler(input) {
    const run = getRun(str(input, 'run_id'));
    if (!run) throw new ToolInputError('No such run.');
    return detailRun(run);
  },
});
