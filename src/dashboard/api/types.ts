/** The shape of one /api/v1 route file. See README.md. */
import type { Store } from '../data.ts';

/** `run.read` covers data any signed-in viewer sees; `settings.write` guards project settings. */
export type ApiScope = 'run.read' | 'settings.write';

export interface ApiContext {
  store: Store;
  /** Values for `:name` segments in the path pattern. */
  params: Record<string, string>;
  query: URLSearchParams;
}

export interface ApiResult {
  status?: number;
  body: unknown;
}

export interface ApiRoute {
  method: 'GET';
  /** Path pattern under /api/v1, such as `/api/v1/runs/:id`. */
  path: string;
  scope: ApiScope;
  handler(ctx: ApiContext): ApiResult;
}

export const notFound = (what: string): ApiResult => ({ status: 404, body: { error: `${what} not found` } });
