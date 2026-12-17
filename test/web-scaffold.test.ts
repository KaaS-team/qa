// The web app scaffold (ticket A17): nav discovered from web/src/pages/*/, no inline styles or scripts anywhere the
// CSP would block them, and the /api/v1 client. Runs without Astro installed or a build; web.yml builds the site.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { apiUrl, getJson } from '../web/src/lib/api.ts';
import { discoverNav, folderOf } from '../web/src/lib/nav.ts';
import { problems } from '../web/scripts/check-dist.ts';

const WEB = 'web';
const PAGES = join(WEB, 'src/pages');
const VENDOR = join(WEB, 'src/vendor/kaas');

function files(dir: string, ext: string[]): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => ext.some((e) => f.endsWith(e)))
    .map((f) => join(dir, f));
}

const icons = new Set([...readFileSync(join(VENDOR, 'ui/Icon.astro'), 'utf8').matchAll(/^\s+(\w+):/gm)].map((m) => m[1]));

test('discoverNav keeps one item per page folder, sorted by order then label, with the current page on', () => {
  const nav = (label: string, order: number) => ({ nav: { label, order, icon: 'play' } });
  const items = discoverNav(
    {
      '../../pages/settings/index.astro': nav('Settings', 900),
      '../../pages/zoo/index.astro': nav('Zoo', 5),
      '../../pages/runs/index.astro': nav('Runs', 20),
      '../../pages/issues/index.astro': nav('Issues', 20),
      '../../pages/runs/[id]/index.astro': nav('Run', 1),
      '../../pages/_draft/index.astro': nav('Draft', 0),
      '../../pages/index.astro': nav('Home', 0),
    },
    '/runs/run-0042/',
  );
  assert.deepEqual(
    items.map((i) => [i.label, i.href, i.on]),
    [
      ['Zoo', '/zoo/', false],
      ['Issues', '/issues/', false],
      ['Runs', '/runs/', true],
      ['Settings', '/settings/', false],
    ],
  );
  assert.equal(folderOf('/src/pages/prs/index.astro'), 'prs');
  assert.equal(folderOf('/src/pages/prs/detail.astro'), undefined);
});

test('discoverNav names the page that exports no usable nav', () => {
  assert.throws(() => discoverNav({ '../../pages/runs/index.astro': {} }), /pages\/runs\/index\.astro must export const nav/);
  assert.throws(() => discoverNav({ '../../pages/runs/index.astro': { nav: { label: 'Runs', icon: 'play' } } }), /nav\.order must be a number/);
  assert.throws(() => discoverNav({ '../../pages/runs/index.astro': { nav: { label: ' ', order: 1, icon: 'play' } } }), /nav\.label/);
});

test('every page folder has an index.astro that exports nav with a label, a unique order and a vendored icon', () => {
  const folders = readdirSync(PAGES, { withFileTypes: true }).filter((d) => d.isDirectory() && !/^[_[]/.test(d.name));
  assert.ok(folders.length > 0, 'web/src/pages has no page folders');
  const orders = new Map<number, string>();
  for (const d of folders) {
    const page = join(PAGES, d.name, 'index.astro');
    assert.ok(existsSync(page), `${d.name}/ is a nav folder with no index.astro`);
    const front = /^---\n([\s\S]*?)\n---/.exec(readFileSync(page, 'utf8'))?.[1] ?? '';
    const m = /export const nav = \{ label: '([^']+)', order: (\d+), icon: '(\w+)' \}/.exec(front);
    assert.ok(m, `${page} must export const nav = { label: '...', order: N, icon: '...' }`);
    const [, label, order, icon] = m as unknown as [string, string, string, string];
    assert.ok(icons.has(icon), `${page}: no ui/Icon named ${icon}`);
    assert.ok(!orders.has(Number(order)), `${page}: order ${order} is also ${orders.get(Number(order))}`);
    orders.set(Number(order), label);
  }
});

test('the shell discovers pages by glob, not by a hand-written list', () => {
  const navSrc = readFileSync(join(WEB, 'src/components/shell/Nav.astro'), 'utf8');
  assert.match(navSrc, /import\.meta\.glob<[^>]*>\('\.\.\/\.\.\/pages\/\*\/index\.astro', \{ eager: true \}\)/);
  assert.match(navSrc, /discoverNav\(/);
});

test('no inline styles or scripts in the app source, and the build keeps CSS in files', () => {
  const own = files(join(WEB, 'src'), ['.astro', '.html']).filter((f) => !f.startsWith(VENDOR));
  for (const f of [...own, ...files(VENDOR, ['.astro'])]) {
    const text = readFileSync(f, 'utf8');
    assert.doesNotMatch(text, /\sstyle\s*=\s*[{"']/, `${f} has an inline style attribute`);
    assert.doesNotMatch(text, /<style[^>]*\bis:inline/, `${f} has an inline <style>`);
    assert.doesNotMatch(text, /define:vars/, `${f} uses define:vars, which renders an inline style`);
    for (const s of text.matchAll(/<script\b([^>]*)>/g)) assert.match(s[1] ?? '', /\bsrc=/, `${f} has a script with no src`);
    assert.doesNotMatch(text, /\son[a-z]+=\{?["']/, `${f} has an inline event handler`);
  }
  const config = readFileSync(join(WEB, 'astro.config.mjs'), 'utf8');
  assert.match(config, /inlineStylesheets: 'never'/);
  assert.match(config, /assetsInlineLimit: 0/);
  assert.match(config, /output: 'static'/);
  assert.match(readFileSync(join(WEB, 'src/layouts/App.astro'), 'utf8'), /http-equiv="Content-Security-Policy"/);
});

test('the built-page check flags inline CSS, inline script and a missing CSP', () => {
  const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'">`;
  assert.deepEqual(problems(`<html><head>${csp}<script src="/theme.js"></script></head><body></body></html>`), []);
  assert.deepEqual(problems('<html><body></body></html>'), ['no CSP meta with default-src none']);
  assert.deepEqual(problems(`${csp}<style>a{}</style>`), ['an inline <style> block']);
  assert.deepEqual(problems(`${csp}<p style="color:red">x</p>`), ['an inline style attribute']);
  assert.deepEqual(problems(`${csp}<script>alert(1)</script>`), ['an inline <script>']);
  assert.deepEqual(problems(`${csp}<button onclick="x()">x</button>`), ['an inline event handler']);
});

test('web is its own npm project on Astro 7.4.x with a lockfile, and web.yml builds it when web/ changes', () => {
  const pkg = JSON.parse(readFileSync(join(WEB, 'package.json'), 'utf8')) as { dependencies: Record<string, string>; scripts: Record<string, string> };
  assert.match(pkg.dependencies.astro ?? '', /^7\.4\.\d+$/);
  assert.match(pkg.scripts.check ?? '', /astro build && node scripts\/check-dist\.ts/);
  const lock = JSON.parse(readFileSync(join(WEB, 'package-lock.json'), 'utf8')) as { packages: Record<string, { version?: string }> };
  assert.equal(lock.packages['node_modules/astro']?.version, pkg.dependencies.astro);
  // The lane could not push .github/workflows (no workflow scope), so the workflow waits in web/ci/ until moved.
  const where = ['.github/workflows/web.yml', join(WEB, 'ci/web.yml')].find((f) => existsSync(f));
  assert.ok(where, 'no web.yml in .github/workflows/ or web/ci/');
  const flow = readFileSync(where, 'utf8');
  assert.match(flow, /paths:\n\s+- 'web\/\*\*'/);
  assert.match(flow, /npm ci/);
  assert.match(flow, /npm run check/);
});

test('the api client reads /api/v1 and turns every failure into a value', async () => {
  assert.equal(apiUrl('runs'), '/api/v1/runs');
  assert.equal(apiUrl('/runs/run-1'), '/api/v1/runs/run-1');
  const seen: string[] = [];
  const ok = (async (u: string) => (seen.push(u), new Response('{"runs":[]}', { status: 200 }))) as unknown as typeof fetch;
  assert.deepEqual(await getJson('runs', ok), { ok: true, data: { runs: [] } });
  assert.deepEqual(seen, ['/api/v1/runs']);
  const missing = (async () => new Response('no', { status: 404 })) as unknown as typeof fetch;
  assert.deepEqual(await getJson('runs', missing), { ok: false, status: 404, message: 'We could not load this page. Try again in a minute.' });
  const down = (async () => {
    throw new TypeError('fetch failed');
  }) as unknown as typeof fetch;
  assert.equal((await getJson('runs', down)).ok, false);
  const html = (async () => new Response('<html>', { status: 200 })) as unknown as typeof fetch;
  assert.deepEqual(await getJson('runs', html), { ok: false, status: 200, message: 'We could not load this page. Try again in a minute.' });
});

test('the sidebar colour runs the full page height from one width', () => {
  // The sidebar is sticky at one screen tall, so on a long page the shell column must paint the side colour and its
  // rule itself, and from the same --side-w as the grid, or the two drift apart.
  const app = readFileSync('web/src/styles/app.css', 'utf8');
  const shell = readFileSync('web/src/components/shell/shell.css', 'utf8');
  assert.match(app, /\.shell \{[^}]*--side-w: \d+px;[^}]*grid-template-columns: var\(--side-w\) /, 'the grid takes its column from --side-w');
  const frame = /body\.app > \.shell \{([^}]*)\}/.exec(shell)?.[1] ?? '';
  assert.match(frame, /background: linear-gradient\(\s*90deg,\s*var\(--ui-side\) calc\(var\(--side-w\) - 1px\),\s*var\(--ui-line\) calc\(var\(--side-w\) - 1px\) var\(--side-w\),\s*var\(--ui-bg\) var\(--side-w\)\s*\)/, 'the shell paints the side column and its rule to the foot');
});
