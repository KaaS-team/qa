/** MCP tool verdict: the agent-facing twin of `kaas-qa verdict`. Owned by Q9 with Q5. */
import { defineTool, notImplementedTool } from '../types.ts';

export default defineTool({
  name: 'verdict',
  description: 'Compute the PR verdict for the flows a diff reaches.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: true },
  handler: notImplementedTool('verdict'),
});
