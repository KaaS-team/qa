// Web screenshots in CI (tickets B18, F03). The browser part runs in .github/workflows/screens.yml; here, without
// Chromium: page discovery, the seeded and empty shot list, the server that serves dist/ with the real /api/v1, the
// seeded workspace, the vendored font, the plain failure sentence and the workflow shape.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { getJson, LOAD_FAILED } from '../web/src/lib/api.ts';
import { MOBILE_RUN, PAGES, WEB_RUN } from '../web/tests/fixtures/seed.ts';
import { discoverPages, HEIGHT, serveDist, shotList, shotName, slugOf, STATES, THEME_KEY, THEMES, WIDTH, workspace } from '../web/tests/screens.ts';

const tmp = mkdtempSync(join(tmpdir(), 'web-screens-'));
const seeded = workspace('seeded');
const empty = workspace('empty');
after(() => {
  for (const d of [tmp, seeded, empty]) rmSync(d, { recursive: true, force: true });
});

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

/** The routes web/src/pages builds, the same way astro does: every index.astro not under _ or [. */
function sourceRoutes(): string[] {
  return readdirSync('web/src/pages', { recursive: true, encoding: 'utf8' })
    .map((f) => f.split('\\').join('/'))
    .filter((f) => f.endsWith('index.astro') && !/(^|\/)[_[]/.test(f))
    .map((f) => `/${f.slice(0, -'index.astro'.length)}`)
    .sort((a, b) => a.localeCompare(b));
}

/** True when the body holds data: some array, at any depth, with an entry in it, or an inline image. */
function hasData(v: unknown): boolean {
  if (typeof v === 'string') return v.startsWith('data:image/');
  if (Array.isArray(v)) return v.length > 0;
  if (v && typeof v === 'object') return Object.values(v).some(hasData);
  return false;
}

test('every index.html in dist is one page, sorted by route, with a file-safe slug', () => {
  assert.deepEqual(discoverPages(dist), [
    { route: '/', slug: 'home' },
    { route: '/runs/', slug: 'runs' },
    { route: '/runs/run/', slug: 'runs-run' },
    { route: '/settings/', slug: 'settings' },
  ]);
  assert.equal(slugOf('/a b/c.d/'), 'a-b-c-d');
});

test('every page is shot twice, seeded and empty, in light and dark at 1440 wide', () => {
  assert.equal(WIDTH, 1440);
  assert.ok(HEIGHT > 0);
  assert.deepEqual([...THEMES], ['light', 'dark']);
  assert.deepEqual([...STATES], ['seeded', 'empty']);
  const pages = discoverPages(dist);
  const shots = shotList(pages);
  assert.equal(shots.length, pages.length * 4);
  for (const p of pages) {
    for (const theme of THEMES) {
      const mine = shots.filter((s) => s.page.route === p.route && s.theme === theme);
      assert.deepEqual(mine.map((s) => s.state), ['seeded', 'empty'], `${p.route} ${theme} is not listed once seeded and once empty`);
    }
  }
  const names = shots.map((s) => s.file);
  assert.equal(new Set(names).size, names.length, 'two shots share a file name');
  assert.ok(names.includes('home.seeded.light.png') && names.includes('runs-run.empty.dark.png'));
  assert.equal(shotName(pages[0]!, 'empty', 'dark'), 'home.empty.dark.png');
});

test('a seeded detail page opens a real run; the empty shot opens bare', () => {
  const shots = shotList([{ route: '/runs/run/', slug: 'runs-run' }, { route: '/mobile/run/', slug: 'mobile-run' }]);
  const url = (route: string, state: string) => shots.find((s) => s.page.route === route && s.state === state)?.url;
  assert.match(url('/runs/run/', 'seeded') ?? '', new RegExp(`\\?id=${WEB_RUN}(&|$)`));
  assert.equal(url('/runs/run/', 'empty'), '/runs/run/');
  assert.equal(url('/mobile/run/', 'seeded'), `/mobile/run/?id=${MOBILE_RUN}`);
});

test('the theme key is the one public/theme.js reads before first paint', () => {
  assert.match(readFileSync('web/public/theme.js', 'utf8'), new RegExp(`var KEY = '${THEME_KEY}'`));
});

test('every page in web/src/pages becomes a route the screenshot run finds, and has a seed entry', () => {
  const routes = sourceRoutes();
  assert.ok(routes.length > 1, 'web/src/pages has no pages');
  const fake = join(tmp, 'fake-dist');
  for (const r of routes) put(fake, `${r.slice(1)}index.html`);
  const found = discoverPages(fake).map((p) => p.route);
  assert.deepEqual(found, routes);
  assert.equal(new Set(discoverPages(fake).map((p) => p.slug)).size, routes.length, 'two pages share a screenshot name');
  assert.deepEqual(Object.keys(PAGES).sort((a, b) => a.localeCompare(b)), routes, 'PAGES in web/tests/fixtures/seed.ts must list every page');
});

test('the seeded server answers 200 with data on every /api/v1 route a page calls', async () => {
  const { server, origin } = await serveDist(dist, seeded);
  try {
    for (const [route, seed] of Object.entries(PAGES)) {
      assert.ok(seed.api.length > 0, `${route} lists no API call`);
      for (const path of seed.api) {
        const res = await fetch(`${origin}/api/v1/${path}`);
        assert.equal(res.status, 200, `${route}: /api/v1/${path} answered ${res.status}`);
        assert.match(res.headers.get('content-type') ?? '', /application\/json/);
        assert.ok(hasData(await res.json()), `${route}: /api/v1/${path} has no data`);
      }
    }
  } finally {
    server.close();
  }
});

test('the page scripts call the API paths PAGES lists for them', () => {
  // Each path's first segment appears in the page's components as a getJson call, so the list does not drift.
  const src = readdirSync('web/src/components', { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts'))
    .map((f) => readFileSync(join('web/src/components', f), 'utf8'))
    .join('\n');
  for (const seed of Object.values(PAGES)) {
    for (const path of seed.api) {
      const head = path.split('/')[0] as string;
      assert.ok(src.includes(`'${head}`) || src.includes(`\`${head}`), `no page script calls ${path}`);
    }
  }
});

test('the seeded workspace has two apps, every mode, all four verdicts, open and resolved issues and a knowledge graph', async () => {
  const { server, origin } = await serveDist(dist, seeded);
  const api = async (p: string) => (await (await fetch(`${origin}/api/v1/${p}`)).json()) as Record<string, unknown>;
  try {
    const runs = (await api('runs')) as { runs: { mode: string; outcome: string }[] };
    for (const mode of ['web', 'mobile', 'api', 'load', 'visual', 'a11y', 'security', 'llm-eval']) {
      const mine = runs.runs.filter((r) => r.mode === mode);
      assert.ok(mine.some((r) => r.outcome === 'failed'), `no failed ${mode} run`);
    }
    assert.ok(runs.runs.some((r) => r.outcome === 'passed'));
    const findings = (await api('findings')) as { findings: { mode: string }[] };
    for (const mode of ['mobile', 'api', 'load', 'visual', 'a11y', 'security', 'llm-eval']) {
      assert.ok(findings.findings.some((f) => f.mode === mode), `no ${mode} finding`);
    }
    const prs = (await api('prs')) as { prs: { verdict: string }[] };
    assert.deepEqual([...new Set(prs.prs.map((p) => p.verdict))].sort(), ['fail', 'pass', 'skipped', 'unverified']);
    const board = (await api('issues-board')) as { counts: Record<string, number> };
    assert.ok(board.counts['open']! > 0 && board.counts['resolved']! > 0);
    const issues = (await api('issues')) as { issues: { status: string }[] };
    assert.ok(issues.issues.some((i) => i.status === 'open') && issues.issues.some((i) => i.status !== 'open'));
    assert.ok(((await api('knowledge')) as { knowledge: unknown }).knowledge);
    const graphs = readdirSync(join(seeded, '.kaas-qa', 'knowledge')).filter((f) => f.endsWith('.json'));
    assert.equal(graphs.length, 2, 'two applications, each with its knowledge graph');
    const runFiles = await api(`runs/${WEB_RUN}/view`);
    assert.ok(runFiles['run']);
    const shot = await fetch(`${origin}/files?run=${MOBILE_RUN}&test=mobile-checkout&path=mobile-checkout-step-1.png`);
    assert.equal(shot.status, 200, 'evidence screenshots load through /files');
    assert.match(shot.headers.get('content-type') ?? '', /image\/png/);
    await shot.arrayBuffer();
  } finally {
    server.close();
  }
});

test('the empty server answers the list routes with empty data, not an error', async () => {
  const { server, origin } = await serveDist(dist, empty);
  try {
    const lists: Record<string, string> = { runs: 'runs', prs: 'prs', load: 'runs', mobile: 'runs', 'issues-board': 'issues', security: 'findings', visual: 'steps' };
    for (const [p, key] of Object.entries(lists)) {
      const res = await fetch(`${origin}/api/v1/${p}`);
      assert.equal(res.status, 200, `${p} answered ${res.status}`);
      assert.deepEqual(((await res.json()) as Record<string, unknown>)[key], [], `${p} has ${key} in the empty workspace`);
    }
  } finally {
    server.close();
  }
});

test('the static server serves pages and assets, sends the API to the dashboard and refuses paths outside dist', async () => {
  const { server, origin } = await serveDist(dist, empty);
  try {
    const home = await fetch(`${origin}/`);
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type') ?? '', /text\/html/);
    assert.equal(await home.text(), '<h1>home</h1>');
    assert.equal(await (await fetch(`${origin}/runs/run/`)).text(), '<h1>run</h1>');
    const css = await fetch(`${origin}/_astro/app.css`);
    assert.match(css.headers.get('content-type') ?? '', /text\/css/);
    await css.text();
    const unknown = await fetch(`${origin}/api/v1/nope`);
    assert.equal(unknown.status, 404);
    assert.deepEqual(await unknown.json(), { error: 'No such API route.' });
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

test('Geist is vendored at the path base.css loads, with its licence', () => {
  const css = readFileSync('web/src/vendor/kaas/base.css', 'utf8');
  assert.match(css, /src: url\(\/fonts\/geist\.woff2\) format\('woff2'\)/);
  const font = 'web/public/fonts/geist.woff2';
  assert.ok(existsSync(font), `${font} is missing`);
  const bytes = readFileSync(font);
  assert.equal(bytes.subarray(0, 4).toString('latin1'), 'wOF2', 'not a woff2 file');
  assert.ok(bytes.length > 20_000, 'the font file is too small to be Geist');
  const licence = readdirSync('web/public/fonts').find((f) => /^(OFL|LICEN[CS]E)/i.test(f));
  assert.ok(licence, 'no licence file beside the font');
  assert.match(readFileSync(join('web/public/fonts', licence), 'utf8'), /SIL OPEN FONT LICENSE Version 1\.1/);
});

test('no string web/src/lib/api.ts shows contains a status number; the status stays in the object', async () => {
  const src = readFileSync('web/src/lib/api.ts', 'utf8');
  const literals = [...src.matchAll(/'([^'\n]*)'|`([^`\n]*)`/g)].map((m) => m[1] ?? m[2] ?? '');
  for (const s of literals) assert.doesNotMatch(s, /\b[1-5]\d\d\b|\$\{[^}]*status/, `api.ts holds ${JSON.stringify(s)}`);
  const answer = (status: number, body = 'x') => (async () => new Response(body, { status })) as unknown as typeof fetch;
  for (const status of [400, 401, 403, 404, 500, 502, 503]) {
    const r = await getJson('runs', answer(status));
    assert.deepEqual(r, { ok: false, status, message: LOAD_FAILED });
  }
  const down = (async () => {
    throw new TypeError('fetch failed');
  }) as unknown as typeof fetch;
  assert.deepEqual(await getJson('runs', down), { ok: false, status: 0, message: LOAD_FAILED });
  assert.deepEqual(await getJson('runs', answer(200, 'not json')), { ok: false, status: 200, message: LOAD_FAILED });
  assert.equal(LOAD_FAILED, 'We could not load this page. Try again in a minute.');
  assert.doesNotMatch(LOAD_FAILED, /\d/);
});

function workflow(): string {
  // A lane stages its workflow at ci/workflows until the orchestrator moves it, so the staged copy is the newer one.
  const flow = ['ci/workflows/screens.yml', '.github/workflows/screens.yml'].find((f) => existsSync(f));
  assert.ok(flow, 'no screens workflow');
  return readFileSync(flow, 'utf8');
}

test('the workflow builds the site, installs Chromium, shoots seeded and empty pages and uploads web-screens', () => {
  const y = workflow();
  assert.match(y, /^name: screens$/m);
  assert.match(y, /- 'web\/\*\*'/);
  // The seeded workspace and the server come from src/dashboard, so a change there reshoots too.
  assert.match(y, /- 'src\/dashboard\/\*\*'/);
  assert.match(y, /npm --prefix web run build/);
  assert.match(y, /npx playwright install --with-deps chromium/);
  assert.match(y, /node web\/tests\/screens\.ts --dist web\/dist --out web-screens/);
  assert.match(y, /uses: actions\/upload-artifact@v4[\s\S]*name: web-screens[\s\S]*path: web-screens\/[\s\S]*if-no-files-found: error/);
  // Every page in both states and both themes must be in the artifact, not just some file.
  assert.match(y, /find web-screens -name '\*\.seeded\.light\.png'/);
  assert.match(y, /\$\{state\}\.\$\{theme\}\.png/);
});

before(() => {
  assert.ok(existsSync(join(seeded, '.kaas-qa', 'runs', `${WEB_RUN}.json`)), 'the seed did not write the web run');
});

test('each shot waits for its videos to load, so no loading spinner covers the poster', () => {
  const src = readFileSync('web/tests/screens.ts', 'utf8');
  const wait = src.indexOf("querySelectorAll('video')).every((v) => v.readyState >= 2");
  assert.ok(wait > 0, 'screens.ts waits for every video to have its first frame');
  assert.ok(wait < src.indexOf('await page.screenshot('), 'and it waits before the screenshot');
});
