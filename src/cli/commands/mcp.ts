/** kaas-qa mcp: serve the kaas-qa tools over MCP on stdio. Owned by Q9. */
import { defineCommand, notImplemented } from '../types.ts';

export default defineCommand({
  name: 'mcp',
  summary: 'Serve the kaas-qa tools over MCP on stdio.',
  owner: 'Q9',
  mcpExempt: 'starts the MCP server itself',
  run: notImplemented('mcp', 'Q9'),
});
