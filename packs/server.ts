/** A tiny JSON router and local server shared by the pack fixture apps. */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';

export interface Ctx {
  body: Record<string, unknown>;
  params: Record<string, string>;
  query: URLSearchParams;
}
export interface Reply {
  status?: number;
  json: unknown;
}
export type RouteHandler = (ctx: Ctx) => Reply;
export type Routes = Record<string, RouteHandler>;

/** A thrown HttpError becomes a JSON error reply. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message = code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function compile(route: string): { method: string; re: RegExp; names: string[] } {
  const [method = 'GET', path = '/'] = route.split(' ');
  const names: string[] = [];
  const src = path.replace(/:(\w+)/g, (_all, n: string) => {
    names.push(n);
    return '([^/]+)';
  });
  return { method, re: new RegExp(`^${src}$`), names };
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  } catch {
    throw new HttpError(400, 'bad_json');
  }
}

/** Build a request handler from `"METHOD /path/:param"` routes plus one HTML page for `/`. */
export function makeHandler(routes: Routes, pageUrl: URL): (req: IncomingMessage, res: ServerResponse) => void {
  const table = Object.entries(routes).map(([route, fn]) => ({ ...compile(route), fn }));
  const send = (res: ServerResponse, status: number, type: string, body: string) =>
    res.writeHead(status, { 'content-type': type }).end(body);
  return (req, res) => {
    const url = new URL(req.url ?? '/', 'http://local');
    if (req.method === 'GET' && url.pathname === '/') {
      send(res, 200, 'text/html; charset=utf-8', readFileSync(pageUrl, 'utf8'));
      return;
    }
    void (async () => {
      try {
        for (const r of table) {
          const m = r.re.exec(url.pathname);
          if (r.method !== req.method || !m) continue;
          const params = Object.fromEntries(r.names.map((n, i) => [n, decodeURIComponent(m[i + 1] ?? '')]));
          const reply = r.fn({ body: await readBody(req), params, query: url.searchParams });
          send(res, reply.status ?? 200, 'application/json', JSON.stringify(reply.json));
          return;
        }
        send(res, 404, 'application/json', JSON.stringify({ error: 'not_found' }));
      } catch (e) {
        if (e instanceof HttpError) send(res, e.status, 'application/json', JSON.stringify({ error: e.code, message: e.message }));
        else send(res, 500, 'application/json', JSON.stringify({ error: 'server_error' }));
      }
    })();
  };
}

export interface RunningFixture {
  url: string;
  close: () => Promise<void>;
}

/** Listen on a free local port. */
export async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<RunningFixture> {
  const server = createServer(handler);
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise<void>((ok) => (server.close(() => ok()), server.closeAllConnections())),
  };
}

export const str = (v: unknown): string => (typeof v === 'string' ? v : '');
export const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
