/** Serves tests/fixtures/app on a free local port. */
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

const root = new URL('./app/', import.meta.url).pathname;

export async function serveFixtureApp(): Promise<{ url: string; server: Server }> {
  const server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    const file = join(root, path === '/' ? 'index.html' : path.replace(/\.\.+/g, ''));
    try {
      res.setHeader('content-type', 'text/html; charset=utf-8').end(readFileSync(file));
    } catch {
      res.statusCode = 404;
      res.end('not found');
    }
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

/** Where the browser e2e writes screenshots, outside test-results/ because `playwright test` empties that; CI uploads this folder as the `e2e-screens` artifact. */
export const SCREENS_DIR = 'e2e-screens';
