/** MCP tool knowledge-get: the app knowledge graph. Read scope. Holds secret refs only. */
import { defineTool } from '../types.ts';
import { readKnowledge } from '../workspace.ts';

export default defineTool({
  name: 'knowledge-get',
  description: 'Get the app knowledge graph: routes, features, logins (secret names only) and edges. Run explore first if empty.',
  scope: 'read',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  async handler() {
    return readKnowledge() ?? { available: false };
  },
});
