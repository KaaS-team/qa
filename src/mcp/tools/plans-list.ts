/** MCP tool plans-list: named groups of tests to run together. Read scope. */
import { defineTool } from '../types.ts';
import { readCollection } from '../workspace.ts';

export default defineTool({
  name: 'plans-list',
  description: 'List test plans: named groups of test ids.',
  scope: 'read',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  async handler() {
    return { plans: readCollection('plans') };
  },
});
