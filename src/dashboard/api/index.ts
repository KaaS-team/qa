/**
 * The /api/v1 router. Routes are discovered from routes/*.ts, so a new route is a new file and
 * no index is edited. A path with no route file answers 404 in JSON.
 */
import { readdirSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import type { RouteRule } from '../../ee/routes.ts';
import type { Store } from '../data.ts';
import type { ApiRoute, ApiResult } from './types.ts';

export const API_PREFIX = '/api/v1';
const DIR = fileURLToPath(new URL('./routes/', import.meta.url));

let cached: Promise<ApiRoute[]> | undefined;

/** Every route file's default export, sorted by path. */
export function loadRoutes(): Promise<ApiRoute[]> {
  cached ??= Promise.all(
    readdirSync(DIR)
      .filter((f) => /\.(ts|js)$/.test(f) && !f.endsWith('.d.ts'))
      .sort()
      .map(async (f) => ((await import(`./routes/${f}`)) as { default: ApiRoute }).default),
  ).then((rs) => rs.sort((a, b) => a.path.localeCompare(b.path)));
  return cached;
}

const compile = (path: string): RegExp => new RegExp(`^${path.replace(/:[A-Za-z_]+/g, '([^/]+)')}/?$`);
const names = (path: string): string[] => [...path.matchAll(/:([A-Za-z_]+)/g)].map((m) => m[1] as string);

export const isApiPath = (pathname: string): boolean => pathname === API_PREFIX || pathname.startsWith(`${API_PREFIX}/`);

/** Guard rules for the routes: each route needs the scope its file names. Unknown API paths need run.read, so they answer 404 only to signed-in callers. */
export async function apiRules(): Promise<RouteRule[]> {
  const routes = await loadRoutes();
  return [
    ...routes.map((r) => ({ method: r.method, pattern: compile(r.path), need: r.scope, example: r.path })),
    { method: 'GET' as const, pattern: /^\/api\/v1(\/.*)?$/, need: 'run.read' as const, example: '/api/v1/none' },
  ];
}

const json = (status: number, body: unknown): ApiResult & { status: number } => ({ status, body });

/** Answers one /api/v1 request. Pure over the store. */
export async function routeApi(store: Store, method: string, rawUrl: string): Promise<{ status: number; body: unknown }> {
  if (method !== 'GET' && method !== 'HEAD') return json(405, { error: 'The API is read only.' });
  const url = new URL(rawUrl, 'http://dashboard.invalid');
  for (const r of await loadRoutes()) {
    const m = compile(r.path).exec(url.pathname);
    if (!m) continue;
    const keys = names(r.path);
    const params: Record<string, string> = {};
    try {
      keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1] as string)));
    } catch {
      return json(400, { error: 'Bad path.' });
    }
    const out = r.handler({ store, params, query: url.searchParams });
    return json(out.status ?? 200, out.body);
  }
  return json(404, { error: 'No such API route.' });
}

/** Writes the JSON reply. */
export function sendApi(req: IncomingMessage, res: ServerResponse, reply: { status: number; body: unknown }): void {
  res.writeHead(reply.status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    'referrer-policy': 'no-referrer',
  });
  res.end(req.method === 'HEAD' ? undefined : JSON.stringify(reply.body));
}
