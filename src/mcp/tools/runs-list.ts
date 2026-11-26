/** MCP tool runs-list: recent runs, newest first. Read scope. */
import { defineTool } from '../types.ts';
import { listRuns } from '../workspace.ts';
import { summarizeRun } from '../view.ts';

export default defineTool({
  name: 'runs-list',
  description: 'List recent runs, newest first, with counts of passed and failed cases.',
  scope: 'read',
  inputSchema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 100 } }, additionalProperties: false },
  async handler(input) {
    const limit = typeof input['limit'] === 'number' ? input['limit'] : 20;
    return { runs: listRuns().slice(0, limit).map(summarizeRun) };
  },
});
