/** MCP tool heal: the agent-facing twin of `kaas-qa heal`. Owned by Q9 with Q4. */
import { defineTool, notImplementedTool } from '../types.ts';

export default defineTool({
  name: 'heal',
  description: 'Repair specs whose selectors or steps drifted.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: true },
  handler: notImplementedTool('heal'),
});
