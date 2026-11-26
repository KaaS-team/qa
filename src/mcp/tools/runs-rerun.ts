/** MCP tool runs-rerun: run the same tests again, by default only the ones that failed. Write scope. */
import { rerun } from '../jobs.ts';
import { defineTool, str } from '../types.ts';
import { summarizeRun } from '../view.ts';

export default defineTool({
  name: 'runs-rerun',
  description: 'Rerun an earlier run against the same URL. By default reruns only failed and errored cases. Use after you fix the app.',
  scope: 'write',
  inputSchema: {
    type: 'object',
    properties: { run_id: { type: 'string' }, which: { enum: ['failed', 'all'], description: 'Default failed.' } },
    required: ['run_id'],
    additionalProperties: false,
  },
  async handler(input) {
    return summarizeRun(await rerun(str(input, 'run_id'), input['which'] === 'all' ? undefined : 'failed'));
  },
});
