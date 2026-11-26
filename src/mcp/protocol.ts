/** MCP over JSON-RPC 2.0: initialize, ping, tools/list and tools/call, with read and write scopes. */
import { loadTools } from './registry.ts';
import { ToolInputError, type Scope, type Tool } from './types.ts';

export const PROTOCOL_VERSION = '2025-06-18';

export interface Rpc {
  jsonrpc: '2.0';
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface Session {
  scopes: ReadonlySet<Scope>;
  /** Where operator detail goes. Never sent to the client. */
  log?: (line: string) => void;
  /** Enterprise route guard (src/ee): per-tool authorization, audit and spend gate. Absent for local stdio. */
  guard?: SessionGuard;
}

export interface SessionGuard {
  /** Whether the caller may use the tool; quiet, so tools/list does not audit. */
  permits(tool: Tool): boolean;
  /** Authorizes, audits and gates one call, then runs it. Throws a ToolInputError when refused. */
  call<T>(tool: Tool, run: () => Promise<T>): Promise<T>;
}

const needs = (t: Tool): Scope => t.scope ?? 'write';
const allowed = (t: Tool, s: Session) => s.scopes.has(needs(t)) && (needs(t) === 'read' || s.scopes.has('write')) && (s.guard?.permits(t) ?? true);

const reply = (id: Rpc['id'], result: unknown) => ({ jsonrpc: '2.0' as const, id: id ?? null, result });
const fail = (id: Rpc['id'], code: number, message: string) => ({ jsonrpc: '2.0' as const, id: id ?? null, error: { code, message } });

/** Handles one message. Returns undefined for a notification, which gets no reply. */
export async function handleMessage(msg: Rpc, session: Session): Promise<object | undefined> {
  if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return fail(msg.id, -32600, 'Invalid request.');
  if (msg.id === undefined) return undefined;
  const params = msg.params ?? {};
  switch (msg.method) {
    case 'initialize':
      return reply(msg.id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'kaas-qa', version: '0.0.0' },
        instructions: 'Start a run with runs-start, poll runs-get, read evidence-get for failures, fix the app, then runs-rerun.',
      });
    case 'ping':
      return reply(msg.id, {});
    case 'tools/list': {
      const tools = (await loadTools()).filter((t) => allowed(t, session));
      return reply(msg.id, { tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: needs(t) === 'read' } })) });
    }
    case 'tools/call': {
      const tool = (await loadTools()).find((t) => t.name === params['name']);
      if (!tool) return fail(msg.id, -32602, 'Unknown tool.');
      // With a guard, the guard authorizes (and audits a denial) inside the call below; the scope check still applies.
      if (!(session.guard ? session.scopes.has(needs(tool)) : allowed(tool, session))) return reply(msg.id, toolError(`This connection has no ${needs(tool)} access, so ${tool.name} is not available.`));
      const args = params['arguments'];
      if (args !== undefined && (typeof args !== 'object' || args === null || Array.isArray(args))) return fail(msg.id, -32602, 'arguments must be an object.');
      try {
        const input = (args ?? {}) as Record<string, unknown>;
        const out = session.guard ? await session.guard.call(tool, () => tool.handler(input)) : await tool.handler(input);
        return reply(msg.id, { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], isError: false });
      } catch (e) {
        if (e instanceof ToolInputError) return reply(msg.id, toolError(e.message));
        session.log?.(`tool ${tool.name} failed: ${(e as Error).stack ?? String(e)}`);
        return reply(msg.id, toolError('The tool could not finish. The operator log has the detail.'));
      }
    }
    default:
      return fail(msg.id, -32601, 'Method not found.');
  }
}

const toolError = (text: string) => ({ content: [{ type: 'text', text }], isError: true });
