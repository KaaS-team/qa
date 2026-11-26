/** A minimal fetch shape so every integration can be tested with recorded responses. */
export interface HttpResponse {
  status: number;
  json(): Promise<unknown>;
}

export type Fetcher = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<HttpResponse>;

export const defaultFetcher: Fetcher = (url, init) => fetch(url, init);

/** Calls the fetcher and returns parsed JSON, or throws a short error without the URL or body. */
export async function getJson(fetcher: Fetcher, url: string, init?: Parameters<Fetcher>[1]): Promise<unknown> {
  const res = await fetcher(url, init);
  if (res.status < 200 || res.status >= 300) throw new Error(`request failed with status ${res.status}`);
  return res.json();
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
