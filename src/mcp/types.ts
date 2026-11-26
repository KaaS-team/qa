/** The shape of one MCP tool. Each file in src/mcp/tools/ default-exports one. */
export interface Tool {
  /** Equals the file name in src/mcp/tools/ and, when it mirrors one, the CLI command name. */
  name: string;
  description: string;
  /** JSON Schema for the tool input. */
  inputSchema: Record<string, unknown>;
  handler(input: Record<string, unknown>): Promise<unknown>;
}

export function defineTool(tool: Tool): Tool {
  return tool;
}

export function notImplementedTool(name: string): Tool['handler'] {
  return async () => {
    throw new Error(`MCP tool ${name}: not implemented yet`);
  };
}
