/** MCP tool plans-get: one test plan. Read scope. */
import { defineTool, str, ToolInputError } from '../types.ts';
import { readCollection } from '../workspace.ts';

export default defineTool({
  name: 'plans-get',
  description: 'Get one test plan by id.',
  scope: 'read',
  inputSchema: { type: 'object', properties: { plan_id: { type: 'string' } }, required: ['plan_id'], additionalProperties: false },
  async handler(input) {
    const plan = readCollection<{ id: string }>('plans').find((p) => p.id === str(input, 'plan_id'));
    if (!plan) throw new ToolInputError('No such plan.');
    return plan;
  },
});
