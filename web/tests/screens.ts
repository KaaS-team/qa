/**
 * Screenshots every built page of the web app at 1440 wide, in light and dark, twice: once over the seeded workspace
 * in web/tests/fixtures/seed.ts and once over an empty one. CI uploads the folder as an artifact
 * (.github/workflows/screens.yml). Run after `astro build`:
 *
 *   node web/tests/screens.ts [--dist web/dist] [--out web-screens] [--chromium /path/to/chrome]
 *
 * It serves dist/ on 127.0.0.1 and hands /api/v1 and /files to the real dashboard handler (src/dashboard/server.ts)
 * over the workspace, so each page draws what the product would show. A seeded page whose API call fails stops the
 * run. Chromium comes from the root package's @playwright/test, so web/ gains no dependency.
 */
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createStore } from '../../src/dashboard/data.ts';
import { handler } from '../../src/dashboard/server.ts';
import { PAGES, seedWorkspace } from './fixtures/seed.ts';

export const WIDTH = 1440;
export const HEIGHT = 900;
export const THEMES = ['light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];
/** Seeded: the workspace in fixtures/seed.ts. Empty: a workspace with nothing in it, so each page shows its empty state. */
export const STATES = ['seeded', 'empty'] as const;
export type State = (typeof STATES)[number];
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

export function shotName(page: Page, state: State, theme: Theme): string {
  return `${page.slug}.${state}.${theme}.png`;
}

export type Shot = { page: Page; state: State; theme: Theme; url: string; file: string };

/**
 * Every shot, state by state: each page once seeded and once empty, in each theme. A seeded detail page opens the real
 * run its PAGES entry names; the empty one opens bare, as a first visit would.
 */
export function shotList(pages: Page[]): Shot[] {
  return STATES.flatMap((state) =>
    THEMES.flatMap((theme) =>
      pages.map((page) => ({ page, state, theme, url: page.route + (state === 'seeded' ? (PAGES[page.route]?.query ?? '') : ''), file: shotName(page, state, theme) })),
    ),
  );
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
  '.txt': 'text/plain; charset=utf-8',
};

/** Paths the dashboard answers: the JSON API and the evidence files it links to. */
export const toDashboard = (path: string): boolean => path === '/api/v1' || path.startsWith('/api/') || path === '/files';

/**
 * Serves dist/ as the dashboard would: a directory answers with its index.html, and /api/v1 and /files go to the
 * dashboard handler over the workspace at `root`. `log` gets the dashboard's operator lines.
 */
export function serveDist(dist: string, root: string, log: (line: string) => void = () => {}): Promise<{ server: Server; origin: string }> {
  const base = resolve(dist);
  const dashboard = handler(createStore(root), log);
  const server = createServer((req, res) => {
    let path: string;
    try {
      path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (toDashboard(path)) return dashboard(req, res);
    let file = resolve(base, `.${path}`);
    if (file !== base && !file.startsWith(base + sep)) {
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

/** A fresh workspace for one state: seeded from the fixtures, or left empty. The caller removes it. */
export function workspace(state: State): string {
  const root = mkdtempSync(join(tmpdir(), `web-screens-${state}-`));
  if (state === 'seeded') seedWorkspace(root);
  return root;
}

export async function shoot(dist: string, out: string, chromiumPath?: string, log: (line: string) => void = console.log): Promise<string[]> {
  const pages = discoverPages(dist);
  if (pages.length === 0) throw new Error(`${dist} has no pages; run astro build first`);
  const unseeded = pages.filter((p) => !PAGES[p.route]);
  if (unseeded.length) throw new Error(`no seed entry in web/tests/fixtures/seed.ts for ${unseeded.map((p) => p.route).join(', ')}`);
  mkdirSync(out, { recursive: true });
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch(chromiumPath ? { executablePath: chromiumPath } : {});
  const written: string[] = [];
  const shots = shotList(pages);
  try {
    for (const state of STATES) {
      const root = workspace(state);
      const { server, origin } = await serveDist(dist, root, (l) => log(`dashboard: ${l}`));
      try {
        for (const theme of THEMES) {
          const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, colorScheme: theme, deviceScaleFactor: 1 });
          await context.addInitScript(([key, value]) => localStorage.setItem(key, value), [THEME_KEY, theme] as const);
          const page = await context.newPage();
          const errors: string[] = [];
          page.on('pageerror', (e) => errors.push(e.message));
          // A seeded page must load every call it makes; an empty one may answer 404 for a run that is not there.
          page.on('response', (r) => {
            const path = new URL(r.url()).pathname;
            if (state === 'seeded' && path.startsWith('/api/') && r.status() >= 400) errors.push(`${path} answered ${r.status()}`);
          });
          for (const s of shots.filter((x) => x.state === state && x.theme === theme)) {
            const res = await page.goto(origin + s.url, { waitUntil: 'networkidle' });
            if (!res?.ok()) throw new Error(`${s.url} answered ${res?.status() ?? 'nothing'}`);
            const applied = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
            if (applied !== theme) throw new Error(`${s.url}: asked for ${theme}, the page has data-theme=${applied}`);
            await page.evaluate(() => document.fonts.ready);
            const geist = await page.evaluate(() => {
              let loaded = false;
              document.fonts.forEach((f) => {
                if (f.family.replace(/["']/g, '') === 'Geist' && f.status === 'loaded') loaded = true;
              });
              return loaded;
            });
            if (!geist) throw new Error(`${s.url}: the Geist font did not load`);
            // A video still loading draws Chromium's spinner over its poster; shoot it once its first frame is in.
            await page.waitForFunction(() => Array.from(document.querySelectorAll('video')).every((v) => v.readyState >= 2 || v.error !== null), undefined, { timeout: 10_000 });
            // Chromium fades the spinner out after the first frame; wait out the fade on pages with a video.
            if (await page.locator('video').count()) await page.waitForTimeout(1500);
            const file = join(out, s.file);
            await page.screenshot({ path: file, fullPage: true, animations: 'disabled' });
            written.push(file);
            log(`${s.url} ${state} ${theme} -> ${file}`);
          }
          if (errors.length) throw new Error(`${state} ${theme}: ${errors.join('; ')}`);
          await context.close();
        }
      } finally {
        server.close();
        rmSync(root, { recursive: true, force: true });
      }
    }
  } finally {
    await browser.close();
  }
  return written;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: { dist: { type: 'string', default: fileURLToPath(new URL('../dist/', import.meta.url)) }, out: { type: 'string', default: 'web-screens' }, chromium: { type: 'string' } },
  });
  shoot(values.dist, values.out, values.chromium).then(
    (files) => console.log(`screens: ${files.length} screenshots at ${WIDTH} wide, ${STATES.join(' and ')}, in ${THEMES.join(' and ')}, in ${values.out}`),
    (e: unknown) => {
      console.error(e instanceof Error ? e.message : String(e));
      process.exit(1);
    },
  );
}
