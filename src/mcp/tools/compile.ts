/** MCP tool compile: the agent-facing twin of `kaas-qa compile`. Owned by Q9 with Q1. */
import { defineTool, notImplementedTool } from '../types.ts';

export default defineTool({
  name: 'compile',
  description: 'Compile markdown tests into plain Playwright specs.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: true },
  handler: notImplementedTool('compile'),
});
