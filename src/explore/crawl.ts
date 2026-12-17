/** Breadth-first crawl. Deterministic: same app and budget give the same graph, in the same order. */
import { parseHtml, type PageInfo } from './html.ts';
import { routeId, routePattern } from './pattern.ts';

export interface FetchResult {
  status: number;
  /** Final path after redirects, with query. Empty when the server did not redirect. */
  redirectedTo?: string;
  html: string;
}

/** How the crawl reads a page. The default uses HTTP; a browser-backed one can replace it. */
export type PageFetcher = (url: URL) => Promise<FetchResult>;

export interface CrawledRoute {
  id: string;
  path: string;
  title: string;
  requiresLogin: boolean;
  isLogin: boolean;
  info: PageInfo;
}

export interface CrawlEdge {
  from: string;
  to: string;
  action: string;
}

export interface CrawlResult {
  routes: CrawledRoute[];
  edges: CrawlEdge[];
  /** True when the page budget stopped the crawl with pages still queued. */
  truncated: boolean;
}

export const httpFetcher: PageFetcher = async (url) => {
  const res = await fetch(url, { redirect: 'manual', headers: { accept: 'text/html' } });
  const loc = res.headers.get('location');
  if (res.status >= 300 && res.status < 400 && loc) {
    return { status: res.status, redirectedTo: new URL(loc, url).pathname + new URL(loc, url).search, html: '' };
  }
  const type = res.headers.get('content-type') ?? '';
  return { status: res.status, html: type.includes('html') ? await res.text() : '' };
};

const SKIP = /^(mailto:|tel:|javascript:|#)/i;
const FILE = /\.(png|jpe?g|gif|svg|ico|css|js|json|pdf|zip|woff2?)$/i;

export async function crawl(base: string, opts: { budget: number; fetcher?: PageFetcher; /** Start from these paths instead of the base path. */ starts?: string[] }): Promise<CrawlResult> {
  const fetcher = opts.fetcher ?? httpFetcher;
  const origin = new URL(base);
  const start = new URL(origin.pathname || '/', origin);
  const seen = new Map<string, CrawledRoute>();
  const edges: CrawlEdge[] = [];
  const edgeKeys = new Set<string>();
  const firsts = opts.starts ? opts.starts.map((p) => new URL(p, origin)) : [start];
  const queue: Array<{ url: URL; from?: string; action?: string }> = firsts.map((url) => ({ url }));
  const queued = new Set<string>(firsts.map((u) => routePattern(u.pathname)));
  let truncated = false;

  const addEdge = (from: string, to: string, action: string) => {
    const key = `${from}\n${to}\n${action}`;
    if (from === to || edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push({ from, to, action });
  };

  while (queue.length > 0) {
    if (seen.size >= opts.budget) {
      truncated = true;
      break;
    }
    const item = queue.shift()!;
    const pattern = routePattern(item.url.pathname);
    const id = routeId(pattern);
    let res: FetchResult;
    try {
      res = await fetcher(item.url);
    } catch (e) {
      if (item.from === undefined) throw e;
      continue;
    }
    const walled = res.status === 401 || res.status === 403;
    let requiresLogin = walled;
    if (res.redirectedTo !== undefined) {
      const target = new URL(res.redirectedTo, origin);
      const targetPattern = routePattern(target.pathname);
      if (targetPattern !== pattern) {
        // A redirect to another page is an auth wall when that page turns out to be a login page.
        const next = routePattern(target.pathname);
        if (!queued.has(next)) {
          queued.add(next);
          queue.unshift({ url: target, from: item.from, action: item.action });
        }
        const walledBy = /login|sign-?in|auth/i.test(target.pathname);
        if (walledBy) {
          seen.set(pattern, {
            id,
            path: pattern,
            title: '',
            requiresLogin: true,
            isLogin: false,
            info: { title: '', links: [], forms: [], buttons: [] },
          });
          if (item.from) addEdge(item.from, id, item.action ?? 'Follow link');
          addEdge(id, routeId(next), 'Redirected to sign in');
        }
        continue;
      }
    }
    const info = res.status < 400 ? parseHtml(res.html) : { title: '', links: [], forms: [], buttons: [] };
    const isLogin = info.forms.some((f) => f.hasPassword);
    if (item.from) addEdge(item.from, id, item.action ?? 'Follow link');
    if (!seen.has(pattern)) seen.set(pattern, { id, path: pattern, title: info.title, requiresLogin, isLogin, info });
    else continue;

    const enqueue = (href: string, action: string) => {
      if (SKIP.test(href)) return;
      let u: URL;
      try {
        u = new URL(href, item.url);
      } catch {
        return;
      }
      if (u.origin !== origin.origin || FILE.test(u.pathname)) return;
      const p = routePattern(u.pathname);
      addEdge(id, routeId(p), action);
      if (queued.has(p)) return;
      queued.add(p);
      queue.push({ url: new URL(u.pathname, origin) });
    };
    for (const l of info.links) enqueue(l.href, l.text ? `Click ${l.text}` : 'Follow link');
    for (const f of info.forms) if (f.method === 'get' && f.action) enqueue(f.action, `Submit ${f.submit}`);
  }

  // Edges to routes that never got fetched (budget) are dropped so the graph has no dangling ids.
  const ids = new Set([...seen.values()].map((r) => r.id));
  return { routes: [...seen.values()], edges: edges.filter((e) => ids.has(e.from) && ids.has(e.to)), truncated };
}
