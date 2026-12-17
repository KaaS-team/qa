/** A minimal MCP client over stdio, enough to call the tools of mobile-mcp. Newline-delimited JSON-RPC, no dependency. */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

export interface ToolContent {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
}

export interface ToolCallResult {
  content: ToolContent[];
  isError?: boolean;
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
}

export const CALL_TIMEOUT_MS = 60_000;

export class McpStdioClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, Pending>();
  private next = 1;
  private buffer = '';
  private closed = false;
  private stderr = '';

  constructor(path: string, args: string[] = [], env: NodeJS.ProcessEnv = process.env) {
    this.child = spawn(path, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child.stdout.on('data', (d: Buffer) => this.onData(d.toString('utf8')));
    this.child.stderr.on('data', (d: Buffer) => (this.stderr = (this.stderr + d.toString('utf8')).slice(-2000)));
    this.child.stdin.on('error', () => {});
    this.child.on('error', (e) => this.fail(e));
    this.child.on('close', () => this.fail(new Error(`mobile-mcp exited.${this.stderr ? ` ${this.stderr.trim()}` : ''}`)));
  }

  private fail(e: Error): void {
    this.closed = true;
    for (const p of this.pending.values()) p.reject(e);
    this.pending.clear();
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let i: number;
    while ((i = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, i).trim();
      this.buffer = this.buffer.slice(i + 1);
      if (!line) continue;
      let msg: { id?: number; result?: unknown; error?: { message?: string } };
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof msg.id !== 'number') continue;
      const p = this.pending.get(msg.id);
      if (!p) continue;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message ?? 'mobile-mcp returned an error.'));
      else p.resolve(msg.result);
    }
  }

  private request(method: string, params: unknown, timeoutMs = CALL_TIMEOUT_MS): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('mobile-mcp is not running.'));
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`mobile-mcp did not answer ${method} in time.`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      });
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  async initialize(): Promise<void> {
    await this.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'kaas-qa', version: '1' } });
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  }

  /** Calls a tool. A tool that reports an error throws with its text. */
  async call(name: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    const r = (await this.request('tools/call', { name, arguments: args })) as ToolCallResult;
    if (r?.isError) throw new Error(textOf(r) || `${name} failed.`);
    return r;
  }

  close(): void {
    this.closed = true;
    this.child.stdin.end();
    this.child.kill('SIGTERM');
  }
}

export const textOf = (r: ToolCallResult): string =>
  (r.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n');
