// Web screenshots in CI (ticket B18). The browser part runs in .github/workflows/screens.yml; here, without Chromium,
// page discovery, file names, the static server and the workflow shape.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { discoverPages, HEIGHT, serveDist, shotName, slugOf, THEME_KEY, THEMES, WIDTH } from '../web/tests/screens.ts';

const tmp = mkdtempSync(join(tmpdir(), 'web-screens-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

function put(root: string, file: string, body = ''): void {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), body);
}

const dist = join(tmp, 'dist');
put(dist, 'index.html', '<h1>home</h1>');
put(dist, 'runs/index.html', '<h1>runs</h1>');
put(dist, 'runs/run/index.html', '<h1>run</h1>');
put(dist, 'settings/index.html', '<h1>settings</h1>');
put(dist, '_astro/app.css', 'body{}');
put(dist, 'theme.js', '//');
put(dist, '404.html', 'missing');
put(tmp, 'secret.txt', 'outside dist');

test('every index.html in dist is one page, sorted by route, with a file-safe slug', () => {
  assert.deepEqual(discoverPages(dist), [
    { route: '/', slug: 'home' },
    { route: '/runs/', slug: 'runs' },
    { route: '/runs/run/', slug: 'runs-run' },
    { route: '/settings/', slug: 'settings' },
  ]);
  assert.equal(slugOf('/a b/c.d/'), 'a-b-c-d');
});

test('each page gets one light and one dark shot at 1440 wide', () => {
  assert.equal(WIDTH, 1440);
  assert.ok(HEIGHT > 0);
  assert.deepEqual([...THEMES], ['light', 'dark']);
  const names = discoverPages(dist).flatMap((p) => THEMES.map((t) => shotName(p, t)));
  assert.equal(new Set(names).size, 8);
  assert.ok(names.includes('home.light.png') && names.includes('runs-run.dark.png'));
});

test('the theme key is the one public/theme.js reads before first paint', () => {
  assert.match(readFileSync('web/public/theme.js', 'utf8'), new RegExp(`var KEY = '${THEME_KEY}'`));
});

test('every page in web/src/pages becomes a route the screenshot run finds', () => {
  const src = 'web/src/pages';
  const routes = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .map((f) => f.split('\\').join('/'))
    .filter((f) => f.endsWith('index.astro') && !/(^|\/)[_[]/.test(f))
    .map((f) => `/${f.slice(0, -'index.astro'.length)}`);
  assert.ok(routes.length > 1, 'web/src/pages has no pages');
  const fake = join(tmp, 'fake-dist');
  for (const r of routes) put(fake, `${r.slice(1)}index.html`);
  const found = discoverPages(fake).map((p) => p.route);
  assert.deepEqual(found, [...routes].sort((a, b) => a.localeCompare(b)));
  assert.equal(new Set(discoverPages(fake).map((p) => p.slug)).size, routes.length, 'two pages share a screenshot name');
});

test('the static server serves pages and assets, answers 503 for the API and refuses paths outside dist', async () => {
  const { server, origin } = await serveDist(dist);
  try {
    const home = await fetch(`${origin}/`);
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type') ?? '', /text\/html/);
    assert.equal(await home.text(), '<h1>home</h1>');
    assert.equal(await (await fetch(`${origin}/runs/run/`)).text(), '<h1>run</h1>');
    const css = await fetch(`${origin}/_astro/app.css`);
    assert.match(css.headers.get('content-type') ?? '', /text\/css/);
    await css.text();
    const api = await fetch(`${origin}/api/v1/runs`);
    assert.equal(api.status, 503);
    assert.match(api.headers.get('content-type') ?? '', /application\/json/);
    await api.text();
    const missing = await fetch(`${origin}/nope/`);
    assert.equal(missing.status, 404);
    await missing.text();
    // fetch would normalise the dots away, so send the raw path.
    const status = await new Promise<number>((ok, fail) => {
      get(`${origin}/x`, { path: '/../secret.txt' }, (res) => {
        res.resume();
        ok(res.statusCode ?? 0);
      }).on('error', fail);
    });
    assert.equal(status, 404, 'a raw .. is resolved inside dist, so the file outside is never found');
    const encoded = await fetch(`${origin}/%2F..%2Fsecret.txt`);
    assert.equal(encoded.status, 403);
    assert.notEqual(await encoded.text(), 'outside dist');
  } finally {
    server.close();
  }
});

test('the workflow builds the site, installs Chromium, runs the script and uploads web-screens', () => {
  const flow = ['.github/workflows/screens.yml', 'web/tests/screens.yml'].find((f) => existsSync(f));
  assert.ok(flow, 'no screens workflow');
  const y = readFileSync(flow, 'utf8');
  assert.match(y, /^name: screens$/m);
  assert.match(y, /- 'web\/\*\*'/);
  assert.match(y, /npm --prefix web run build/);
  assert.match(y, /npx playwright install --with-deps chromium/);
  assert.match(y, /node web\/tests\/screens\.ts --dist web\/dist --out web-screens/);
  assert.match(y, /uses: actions\/upload-artifact@v4[\s\S]*name: web-screens[\s\S]*path: web-screens\/[\s\S]*if-no-files-found: error/);
});
