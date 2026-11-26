/** Route patterns: dedupe /orders/1 and /orders/2 into /orders/:id so the crawl does not walk every record. */
const ID = /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,})$/i;

export function routePattern(pathname: string): string {
  const parts = pathname.split('/').map((p) => (ID.test(p) ? ':id' : p));
  const joined = parts.join('/').replace(/\/+$/, '');
  return joined === '' ? '/' : joined;
}

/** A stable route id from a path pattern: "/" is home, "/orders/:id" is orders-id. */
export function routeId(pattern: string): string {
  if (pattern === '/') return 'home';
  return pattern
    .slice(1)
    .replace(/:/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();
}
