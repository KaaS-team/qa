/** kaas-qa mcp: serve the kaas-qa tools over MCP, or write a client's config. Owned by Q9. */
import { parseArgs } from 'node:util';
import { eeGuard } from '../../ee-guard.ts';
import { defineCommand } from '../types.ts';

// Top level on purpose: tsc 5.9 does not rewrite `.ts` in an `import()` inside an object-literal
// method, so the built bin could not find the module (test/built-bin.test.ts).
const mcpConfigure = () => import('../../mcp/configure.ts');
const mcpWorkspace = () => import('../../mcp/workspace.ts');
const mcpServer = () => import('../../mcp/server.ts');

const USAGE = [
  'usage: kaas-qa mcp [--scope read|write]            serve over stdio',
  '       kaas-qa mcp --http <port> [--scope write]   serve over HTTP with OAuth',
  '       kaas-qa mcp configure --client claude-code|codex|cursor [--scope read|write] [--http <url>]',
].join('\n');

export default defineCommand({
  name: 'mcp',
  summary: 'Serve the kaas-qa tools over MCP, or write an MCP client config.',
  owner: 'Q9',
  usage: USAGE,
  mcpExempt: 'starts the MCP server itself',
  async run(ctx) {
    let args;
    try {
      args = parseArgs({
        args: ctx.argv,
        allowPositionals: true,
        options: { client: { type: 'string' }, scope: { type: 'string' }, http: { type: 'string' }, home: { type: 'string' } },
      });
    } catch (e) {
      ctx.err(`${(e as Error).message}\n${USAGE}`);
      return 2;
    }
    const { client, scope, http, home } = args.values;
    if (scope !== undefined && scope !== 'read' && scope !== 'write') {
      ctx.err(`--scope must be read or write.\n${USAGE}`);
      return 2;
    }
    const [sub, ...extra] = args.positionals;
    if (sub === 'configure' && extra.length === 0) {
      const { CLIENTS, configure } = await mcpConfigure();
      const c = CLIENTS.find((x) => x === client);
      if (!c) {
        ctx.err(`--client must be one of ${CLIENTS.join(', ')}.\n${USAGE}`);
        return 2;
      }
      try {
        const path = configure({ client: c, cwd: ctx.cwd, home, scope, http });
        ctx.out(`wrote ${path}`);
        return 0;
      } catch (e) {
        ctx.err((e as Error).message);
        return 1;
      }
    }
    if (sub !== undefined) {
      ctx.err(USAGE);
      return 2;
    }
    const { setWorkspace } = await mcpWorkspace();
    setWorkspace(ctx.cwd);
    const { serveHttp, serveStdio } = await mcpServer();
    if (http !== undefined) {
      const port = Number(http);
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        ctx.err(`--http takes a port number here.\n${USAGE}`);
        return 2;
      }
      let guard;
      try {
        guard = await eeGuard(ctx.cwd, ctx.err);
      } catch (e) {
        ctx.err((e as Error).message);
        return 1;
      }
      const s = await serveHttp({ port, guard });
      ctx.err(guard ? `kaas-qa MCP on ${s.url}/mcp. Every call needs a token for a provisioned principal.` : `kaas-qa MCP on ${s.url}/mcp. Approval code for new connections: ${s.oauth.approvalCode}`);
      await new Promise<void>((done) => s.server.once('close', done));
      return 0;
    }
    await serveStdio({ scope: scope ?? 'write' });
    return 0;
  },
});
