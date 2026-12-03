/** The shape of one CLI command. Each file in src/cli/commands/ default-exports one. */
export interface CommandContext {
  argv: string[];
  cwd: string;
  out: (line: string) => void;
  err: (line: string) => void;
}

export interface Command {
  /** Equals the file name in src/cli/commands/ and, unless exempt, a tool in src/mcp/tools/. */
  name: string;
  summary: string;
  /** Printed to stdout, with exit 0, for `kaas-qa <name> --help` or `-h`. Starts with `usage: kaas-qa <name>`. */
  usage: string;
  /** Ticket id that owns the implementation, for example Q1. */
  owner: string;
  /** Why this command has no MCP tool. Absent means a tool of the same name must exist. */
  mcpExempt?: string;
  run(ctx: CommandContext): Promise<number>;
}

export function defineCommand(command: Command): Command {
  return command;
}

/** Placeholder body for a command whose ticket has not landed. Exit code 2 means not implemented. */
export function notImplemented(name: string, owner: string): Command['run'] {
  return async (ctx) => {
    ctx.err(`kaas-qa ${name}: not implemented yet (${owner})`);
    return 2;
  };
}
