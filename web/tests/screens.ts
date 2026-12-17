/**
 * Screenshots every built page of the web app at 1440 wide, once in light and once in dark, into one folder that CI
 * uploads as an artifact (.github/workflows/screens.yml). Run after `astro build`:
 *
 *   node web/tests/screens.ts [--dist web/dist] [--out web-screens] [--chromium /path/to/chrome]
 *
 * It serves dist/ on 127.0.0.1 with a small static server. Every /api/ request answers 503, so each page shows the
 * state it falls back to when the dashboard is down, the same in every run. Chromium comes from the root package's
 * @playwright/test, so web/ gains no dependency.
 */
import { createReadStream, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const WIDTH = 1440;
export const HEIGHT = 900;
export const THEMES = ['light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];
/** The localStorage key public/theme.js reads before first paint. */
export const THEME_KEY = 'kaas-qa-theme';

export type Page = { route: string; slug: string };

/** Every index.html under dist/ is one page; route is its URL with the trailing slash the site uses. */
export function discoverPages(dist: string): Page[] {
  const files = readdirSync(dist, { recursive: true, encoding: 'utf8' })
    .map((f) => f.split(sep).join('/'))
    .filter((f) => f === 'index.html' || f.endsWith('/index.html'));
  return files
    .map((f) => {
      const dir = f.slice(0, -'index.html'.length);
      return { route: `/${dir}`, slug: slugOf(`/${dir}`) };
    })
    .sort((a, b) => a.route.localeCompare(b.route));
}

/** `/` is home, `/runs/run/` is runs-run. */
export function slugOf(route: string): string {
  const s = route.replace(/^\/+|\/+$/g, '').replace(/[^a-zA-Z0-9]+/g, '-');
  return s === '' ? 'home' : s;
}

export function shotName(page: Page, theme: Theme): string {
  return `${page.slug}.${theme}.png`;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.webm': 'video/webm',
};

/** Serves dist/ as the dashboard would: a directory answers with its index.html, /api/ answers 503. */
export function serveDist(dist: string): Promise<{ server: Server; origin: string }> {
  const root = resolve(dist);
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
    if (path.startsWith('/api/')) {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'no dashboard in the screenshot run' }));
      return;
    }
    let file = resolve(root, `.${path}`);
    if (file !== root && !file.startsWith(root + sep)) {
      res.writeHead(403).end();
      return;
    }
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
    if (!existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
    createReadStream(file).pipe(res);
  });
  return new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => ok({ server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }));
  });
}

export async function shoot(dist: string, out: string, chromiumPath?: string, log: (line: string) => void = console.log): Promise<string[]> {
  const pages = discoverPages(dist);
  if (pages.length === 0) throw new Error(`${dist} has no pages; run astro build first`);
  mkdirSync(out, { recursive: true });
  const { chromium } = await import('@playwright/test');
  const { server, origin } = await serveDist(dist);
  const browser = await chromium.launch(chromiumPath ? { executablePath: chromiumPath } : {});
  const written: string[] = [];
  try {
    for (const theme of THEMES) {
      const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, colorScheme: theme, deviceScaleFactor: 1 });
      await context.addInitScript(([key, value]) => localStorage.setItem(key, value), [THEME_KEY, theme] as const);
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      for (const p of pages) {
        const res = await page.goto(origin + p.route, { waitUntil: 'networkidle' });
        if (!res?.ok()) throw new Error(`${p.route} answered ${res?.status() ?? 'nothing'}`);
        const applied = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
        if (applied !== theme) throw new Error(`${p.route}: asked for ${theme}, the page has data-theme=${applied}`);
        await page.evaluate(() => document.fonts.ready);
        const file = join(out, shotName(p, theme));
        await page.screenshot({ path: file, fullPage: true, animations: 'disabled' });
        written.push(file);
        log(`${p.route} ${theme} -> ${file}`);
      }
      if (errors.length) throw new Error(`script errors in ${theme}: ${errors.join('; ')}`);
      await context.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
  return written;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: { dist: { type: 'string', default: fileURLToPath(new URL('../dist/', import.meta.url)) }, out: { type: 'string', default: 'web-screens' }, chromium: { type: 'string' } },
  });
  shoot(values.dist, values.out, values.chromium).then(
    (files) => console.log(`screens: ${files.length} screenshots at ${WIDTH} wide in ${THEMES.join(' and ')}, in ${values.out}`),
    (e: unknown) => {
      console.error(e instanceof Error ? e.message : String(e));
      process.exit(1);
    },
  );
}
