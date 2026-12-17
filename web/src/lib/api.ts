/**
 * The web app's only data source: `/api/v1` on the dashboard server that serves it. Pages are static, so they fetch
 * in the browser. A failure is a value, not a throw, so a page can show its empty or error state.
 *
 * `message` is what the page shows: one plain sentence with no status code or server detail. `status` stays in the
 * object for logs (0 when the server did not answer).
 */
export const API_BASE = '/api/v1';

/** The one sentence a page shows when its data does not load. */
export const LOAD_FAILED = 'We could not load this page. Try again in a minute.';

export type ApiResult<T> = { ok: true; data: T } | { ok: false; status: number; message: string };

/** `runs` and `/runs` both become `/api/v1/runs`. */
export function apiUrl(path: string): string {
  return `${API_BASE}/${path.replace(/^\/+/, '')}`;
}

export async function getJson<T>(path: string, fetcher: typeof fetch = fetch): Promise<ApiResult<T>> {
  let res: Response;
  try {
    res = await fetcher(apiUrl(path), { headers: { accept: 'application/json' }, credentials: 'same-origin' });
  } catch {
    return { ok: false, status: 0, message: LOAD_FAILED };
  }
  if (!res.ok) return { ok: false, status: res.status, message: LOAD_FAILED };
  try {
    return { ok: true, data: (await res.json()) as T };
  } catch {
    return { ok: false, status: res.status, message: LOAD_FAILED };
  }
}
