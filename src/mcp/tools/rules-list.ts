/** MCP tool rules-list: standing rules the test agent follows. Read scope. */
import { defineTool } from '../types.ts';
import { readCollection } from '../workspace.ts';

export default defineTool({
  name: 'rules-list',
  description: 'List the rules the test agent follows, for example "dismiss the cookie banner first".',
  scope: 'read',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  async handler() {
    return { rules: readCollection('rules') };
  },
});
