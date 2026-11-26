/** MCP tool labels-list: labels on test cases. Read scope. */
import { defineTool } from '../types.ts';
import { readCollection } from '../workspace.ts';

export default defineTool({
  name: 'labels-list',
  description: 'List labels by test case.',
  scope: 'read',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  async handler() {
    return { labels: readCollection('labels') };
  },
});
