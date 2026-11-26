/** MCP tool explore: the agent-facing twin of `kaas-qa explore`. Owned by Q9 with Q3. */
import { defineTool, notImplementedTool } from '../types.ts';

export default defineTool({
  name: 'explore',
  description: 'Crawl the app and write its knowledge graph.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: true },
  handler: notImplementedTool('explore'),
});
