/** MCP tool run: the agent-facing twin of `kaas-qa run`. Owned by Q9 with Q1. */
import { defineTool, notImplementedTool } from '../types.ts';

export default defineTool({
  name: 'run',
  description: 'Run tests against a target URL, live or from the replay cache.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: true },
  handler: notImplementedTool('run'),
});
