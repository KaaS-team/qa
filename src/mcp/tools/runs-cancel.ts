/** MCP tool runs-cancel: stop a running run after its current case. Write scope. */
import { cancelRun } from '../jobs.ts';
import { defineTool, str } from '../types.ts';
import { summarizeRun } from '../view.ts';

export default defineTool({
  name: 'runs-cancel',
  description: 'Cancel a running run. The case in progress finishes, the rest are skipped. This does not delete anything.',
  scope: 'write',
  inputSchema: { type: 'object', properties: { run_id: { type: 'string' } }, required: ['run_id'], additionalProperties: false },
  async handler(input) {
    return summarizeRun(cancelRun(str(input, 'run_id')));
  },
});
