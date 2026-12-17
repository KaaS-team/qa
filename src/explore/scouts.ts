/** Explore v2: parallel scouts crawl shares of the app, a verifier re-fetches what they found. Deterministic. */
import { crawl, httpFetcher, type CrawlEdge, type CrawlResult, type CrawledRoute, type PageFetcher } from './crawl.ts';
import { routeId, routePattern } from './pattern.ts';

export interface ScoutOptions {
  budget: number;
  fetcher?: PageFetcher;
  /** Number of scouts. 1 (the default) is the plain crawl. */
  scouts?: number;
  /** Re-fetch every found route and drop the ones that do not answer. */
  verify?: boolean;
}

const SKIP = /^(mailto:|tel:|javascript:|#)/i;
const FILE = /\.(png|jpe?g|gif|svg|ico|css|js|json|pdf|zip|woff2?)$/i;

/** Distinct same-origin route patterns linked from a page, in page order, without the page itself. */
function seedsOf(root: CrawledRoute, origin: URL): Array<{ path: string; action: string }> {
  const out = new Map<string, string>();
  for (const l of root.info.links) {
    if (SKIP.test(l.href)) continue;
    let u: URL;
    try {
      u = new URL(l.href, origin);
    } catch {
      continue;
    }
    if (u.origin !== origin.origin || FILE.test(u.pathname)) continue;
    const p = routePattern(u.pathname);
    if (p !== root.path && !out.has(p)) out.set(p, l.text ? `Click ${l.text}` : 'Follow link');
  }
  return [...out].map(([path, action]) => ({ path, action }));
}

/** A route answers when it is a page, an auth wall, or a login redirect. Not found and server errors do not. */
async function answers(r: CrawledRoute, base: URL, fetcher: PageFetcher): Promise<boolean> {
  // A pattern such as /orders/:id has no real id to ask for, so it is kept.
  if (r.requiresLogin || r.path.includes(':id')) return true;
  try {
    const res = await fetcher(new URL(r.path, base));
    return res.redirectedTo !== undefined || res.status < 400 || res.status === 401 || res.status === 403;
  } catch {
    return false;
  }
}

export async function scoutCrawl(base: string, o: ScoutOptions): Promise<CrawlResult> {
  const fetcher = o.fetcher ?? httpFetcher;
  const scouts = Math.max(1, Math.floor(o.scouts ?? 1));
  let result: CrawlResult;
  if (scouts === 1) {
    result = await crawl(base, { budget: o.budget, fetcher });
  } else {
    result = await fanOut(base, o.budget, scouts, fetcher);
  }
  if (!o.verify) return result;
  const origin = new URL(base);
  const keep = new Set<string>();
  const checked = await Promise.all(result.routes.map((r) => answers(r, origin, fetcher)));
  result.routes.forEach((r, i) => checked[i] && keep.add(r.id));
  return {
    routes: result.routes.filter((r) => keep.has(r.id)),
    edges: result.edges.filter((e) => keep.has(e.from) && keep.has(e.to)),
    truncated: result.truncated,
  };
}

async function fanOut(base: string, budget: number, scouts: number, fetcher: PageFetcher): Promise<CrawlResult> {
  const origin = new URL(base);
  const first = await crawl(base, { budget: 1, fetcher });
  const root = first.routes[0];
  const seeds = root ? seedsOf(root, origin) : [];
  if (!root || seeds.length === 0) return crawl(base, { budget, fetcher });

  const groups: string[][] = Array.from({ length: Math.min(scouts, seeds.length) }, () => []);
  seeds.forEach((s, i) => groups[i % groups.length]!.push(s.path));
  const share = Math.max(1, Math.ceil((budget - 1) / groups.length));
  const parts = await Promise.all(
    groups.map((starts) => crawl(base, { budget: share, fetcher, starts }).catch((): CrawlResult => ({ routes: [], edges: [], truncated: false }))),
  );

  const routes = new Map<string, CrawledRoute>([[root.id, root]]);
  const edges: CrawlEdge[] = [];
  const edgeKeys = new Set<string>();
  const addEdge = (e: CrawlEdge) => {
    const key = `${e.from}\n${e.to}\n${e.action}`;
    if (e.from === e.to || edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push(e);
  };
  let truncated = false;
  for (const p of parts) {
    truncated ||= p.truncated;
    for (const r of p.routes) if (!routes.has(r.id)) routes.set(r.id, r);
    for (const e of p.edges) addEdge(e);
  }
  const all = [...routes.values()];
  const kept = all.slice(0, budget);
  if (all.length > kept.length) truncated = true;
  const ids = new Set(kept.map((r) => r.id));
  for (const s of seeds) addEdge({ from: root.id, to: routeId(s.path), action: s.action });
  return { routes: kept, edges: edges.filter((e) => ids.has(e.from) && ids.has(e.to)), truncated };
}
