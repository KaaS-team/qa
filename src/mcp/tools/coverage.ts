/** MCP tool coverage: the agent-facing twin of `kaas-qa coverage`. Owned by Q9 with Q10. */
import { defineTool, notImplementedTool } from '../types.ts';

export default defineTool({
  name: 'coverage',
  description: 'Report which routes and features have tests.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: true },
  handler: notImplementedTool('coverage'),
});
