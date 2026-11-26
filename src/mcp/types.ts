/** The shape of one MCP tool. Each file in src/mcp/tools/ default-exports one. */
export type Scope = 'read' | 'write';

export interface Tool {
  /** Equals the file name in src/mcp/tools/ and, when it mirrors one, the CLI command name. */
  name: string;
  description: string;
  /** JSON Schema for the tool input. */
  inputSchema: Record<string, unknown>;
  /** Scope a caller needs. Absent means write, so an unlabelled tool fails closed. */
  scope?: Scope;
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

/** A tool input problem the caller can fix. Its message is safe to show to a customer. */
export class ToolInputError extends Error {}

export function str(input: Record<string, unknown>, key: string, required = true): string {
  const v = input[key];
  if (typeof v === 'string' && v.length > 0) return v;
  if (required) throw new ToolInputError(`${key} is required.`);
  return '';
}
