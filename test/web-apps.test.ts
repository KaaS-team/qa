// Ticket B01: GET /api/v1/apps and /api/v1/apps/:id (apps, environments, repo, onboarding steps), the view model the
// Applications and Get started pages draw, and the pages' wiring. No browser and no Astro build: web.yml builds them.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { routeApi } from '../src/dashboard/api/index.ts';
import { parseRemote, remoteUrl, safeUrl } from '../src/dashboard/api/routes/apps.ts';
import { createStore, handler } from '../src/dashboard/index.ts';
import { appCard, appsView, hostOf, repoLine, stepsView, type AppsBody } from '../web/src/components/apps/model.ts';

function workspace(files: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'kaas-web-apps-'));
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(join(root, p, '..'), { recursive: true });
    writeFileSync(join(root, p), text);
  }
  return root;
}

const CONFIG = JSON.stringify({
  app: { name: 'Shop', url: 'https://shop.example.test' },
  environments: [
    { id: 'staging', name: 'Staging', url: 'https://qa:hunter2@staging.shop.test/' },
    { id: 'prod', name: 'Production', url: 'https://shop.example.test/', default: true },
    { id: 'bad', name: 'Bad', url: 'javascript:alert(1)' },
  ],
  logins: [{ id: 'shopper', persona: 'Shopper', secret_ref: 'QA_SHOPPER_LOGIN', totp_ref: 'QA_SHOPPER_TOTP' }],
  inbox: { provider: 'http', url: 'https://mail.test', header_ref: 'QA_INBOX_KEY' },
});
const GIT = '[core]\n\tbare = false\n[remote "upstream"]\n\turl = git@gitlab.com:other/fork.git\n[remote "origin"]\n\turl = https://bot:ghp_SECRET@github.com/acme/shop.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n';

const get = async (root: string, path: string) => routeApi(createStore(root), 'GET', path);

test('parseRemote keeps host and path and drops every credential', () => {
  assert.deepEqual(parseRemote('https://bot:ghp_SECRET@github.com/acme/shop.git'), { remote: 'github.com/acme/shop', provider: 'github', slug: 'acme/shop' });
  assert.deepEqual(parseRemote('git@github.com:acme/shop.git'), { remote: 'github.com/acme/shop', provider: 'github', slug: 'acme/shop' });
  assert.deepEqual(parseRemote('ssh://git@GitLab.com:22/group/sub/app'), { remote: 'gitlab.com/group/sub/app', provider: 'gitlab', slug: 'sub/app' });
  assert.equal(parseRemote('https://x-token-auth:abc@bitbucket.org/team/repo')?.provider, 'bitbucket');
  assert.deepEqual(parseRemote('https://git.internal/repo'), { remote: 'git.internal/repo', provider: 'other', slug: null });
  assert.equal(parseRemote('/srv/git/shop.git'), undefined);
  assert.equal(parseRemote('file:///srv/git/shop.git'), undefined);
  assert.equal(parseRemote(''), undefined);
  assert.equal(safeUrl('https://u:p@staging.shop.test/x'), 'https://staging.shop.test/x');
  assert.equal(safeUrl('javascript:alert(1)'), '');
});

test('remoteUrl reads origin from a git config, else the first remote with a url', () => {
  assert.equal(remoteUrl(GIT), 'https://bot:ghp_SECRET@github.com/acme/shop.git');
  assert.equal(remoteUrl('[remote "upstream"]\n\turl = git@gitlab.com:a/b.git\n'), 'git@gitlab.com:a/b.git');
  assert.equal(remoteUrl('[remote "origin"]\n\tfetch = x\n[branch "main"]\n\turl = nope\n'), undefined);
  assert.equal(remoteUrl(''), undefined);
});

test('an empty workspace has no apps, no repo, and onboarding starts at add your app', async () => {
  const res = await get(workspace(), '/api/v1/apps');
  assert.equal(res.status, 200);
  const body = res.body as AppsBody;
  assert.deepEqual(body.apps, []);
  assert.equal(body.repo, null);
  assert.equal(body.onboarding.done, false);
  assert.equal(body.onboarding.next, 'app');
  assert.deepEqual(
    body.onboarding.steps.map((s) => [s.id, s.done, s.href]),
    [
      ['app', false, '/setup/app'],
      ['environments', false, '/setup/environments'],
      ['repo', false, '/onboarding/#repo'],
    ],
  );
});

test('a set-up workspace lists the app, its environments and the repo, with no secret or credential in the body', async () => {
  const root = workspace({ 'kaas-qa.config.json': CONFIG, '.git/config': GIT, '.github/workflows/qa.yml': 'steps:\n  - run: npx kaas-qa pr\n' });
  const res = await get(root, '/api/v1/apps');
  const body = res.body as AppsBody;
  assert.equal(body.apps.length, 1);
  const app = body.apps[0]!;
  assert.equal(app.id, 'shop');
  assert.equal(app.name, 'Shop');
  assert.deepEqual(
    app.environments.map((e) => [e.id, e.url, e.default]),
    [
      ['staging', 'https://staging.shop.test/', false],
      ['prod', 'https://shop.example.test/', true],
    ],
    'credentials dropped from URLs and a non-http URL left out',
  );
  assert.equal(app.default_environment, 'prod');
  assert.deepEqual(body.repo, { remote: 'github.com/acme/shop', provider: 'github', slug: 'acme/shop', ci: true });
  assert.equal(body.onboarding.done, true);
  assert.equal(body.onboarding.next, null);
  const json = JSON.stringify(res.body);
  for (const secret of ['hunter2', 'ghp_SECRET', 'QA_SHOPPER_LOGIN', 'QA_SHOPPER_TOTP', 'QA_INBOX_KEY', 'shopper', 'javascript']) assert.ok(!json.includes(secret), secret);
});

test('onboarding marks the repo step open until CI runs kaas-qa, and the first environment is default when none is marked', async () => {
  const config = JSON.stringify({ app: { name: 'Shop', url: 'https://shop.test' }, environments: [{ id: 'qa', name: 'QA', url: 'https://qa.shop.test' }] });
  const root = workspace({ 'kaas-qa.config.json': config, '.git/config': GIT, '.github/workflows/ci.yml': 'steps:\n  - run: npm test\n' });
  const body = (await get(root, '/api/v1/apps')).body as AppsBody;
  assert.equal(body.apps[0]!.default_environment, 'qa');
  assert.equal(body.repo?.ci, false);
  assert.equal(body.onboarding.next, 'repo');
  const appOnly = workspace({ 'kaas-qa.config.json': JSON.stringify({ app: { url: 'https://shop.test:8443' } }) });
  const b2 = (await get(appOnly, '/api/v1/apps')).body as AppsBody;
  assert.equal(b2.apps[0]!.name, 'shop.test:8443', 'an app with no name is named by its host');
  assert.equal(b2.apps[0]!.default_environment, null);
  assert.equal(b2.onboarding.next, 'environments');
});

test('a worktree reads its remote through the .git file and commondir', async () => {
  const root = workspace({ 'main/.git/config': GIT, 'main/.git/worktrees/wt/commondir': '../..\n', 'wt/.git': 'gitdir: ../main/.git/worktrees/wt\n' });
  const body = (await get(join(root, 'wt'), '/api/v1/apps')).body as AppsBody;
  assert.equal(body.repo?.remote, 'github.com/acme/shop');
});

test('an unreadable config answers with an error and no apps', async () => {
  const body = (await get(workspace({ 'kaas-qa.config.json': '{nope' }), '/api/v1/apps')).body as AppsBody;
  assert.deepEqual(body.apps, []);
  assert.equal(body.error, 'The config file cannot be read.');
});

test('/api/v1/apps/:id answers one app or 404', async () => {
  const root = workspace({ 'kaas-qa.config.json': CONFIG });
  const one = await get(root, '/api/v1/apps/shop');
  assert.equal(one.status, 200);
  assert.equal((one.body as { app: { name: string } }).app.name, 'Shop');
  const none = await get(root, '/api/v1/apps/nope');
  assert.equal(none.status, 404);
  assert.deepEqual(none.body, { error: 'Application not found' });
});

test('every onboarding step href is a page the dashboard serves', async () => {
  const root = workspace();
  const s = createServer(handler(createStore(root), () => {}));
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  try {
    const base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
    const body = (await get(root, '/api/v1/apps')).body as AppsBody;
    for (const step of body.onboarding.steps.filter((x) => x.href.startsWith('/setup/'))) {
      assert.equal((await fetch(base + step.href)).status, 200, step.href);
    }
  } finally {
    s.close();
  }
});

test('the view model: error states by status, empty, and a list with steps and progress', () => {
  assert.deepEqual(appsView({ ok: false, status: 401, message: 'x' }).kind, 'error');
  const v401 = appsView({ ok: false, status: 401, message: 'x' });
  assert.ok(v401.kind === 'error' && /Sign in/.test(v401.title));
  const v403 = appsView({ ok: false, status: 403, message: 'x' });
  assert.ok(v403.kind === 'error' && /No access/.test(v403.title));
  const v0 = appsView({ ok: false, status: 0, message: 'The dashboard server did not answer.' });
  assert.ok(v0.kind === 'error' && v0.message.startsWith('The dashboard server did not answer.'));
  assert.equal(appsView({ ok: true, data: { runs: [] } }).kind, 'error', 'an unknown shape is an error, not an empty list');

  const steps = [
    { id: 'app' as const, label: 'Add your app', done: true, href: '/setup/app' },
    { id: 'environments' as const, label: 'Add an environment', done: false, href: '/setup/environments' },
    { id: 'repo' as const, label: 'Connect your repo', done: false, href: '/onboarding/#repo' },
  ];
  const sv = stepsView(steps);
  assert.deepEqual(sv.steps.map((s) => s.state), ['done', 'next', 'todo']);
  assert.deepEqual(sv.progress, { done: 1, total: 3, label: '1 of 3 done' });
  assert.equal(stepsView(steps.map((s) => ({ ...s, done: true }))).progress.label, 'All set');

  const empty: AppsBody = { apps: [], repo: null, onboarding: { done: false, next: 'app', steps } };
  assert.equal(appsView({ ok: true, data: empty }).kind, 'empty');
  const broken = appsView({ ok: true, data: { ...empty, error: 'The config file cannot be read.' } });
  assert.ok(broken.kind === 'error' && /config file/.test(broken.title));

  const app = {
    id: 'shop',
    name: 'Shop',
    url: 'https://shop.test/',
    environments: [
      { id: 'staging', name: 'Staging', url: 'https://staging.shop.test/', default: false },
      { id: 'prod', name: 'Production', url: 'https://shop.test/', default: true },
    ],
    default_environment: 'prod',
  };
  const list = appsView({ ok: true, data: { apps: [app], repo: { remote: 'github.com/a/b', provider: 'github', slug: 'a/b', ci: false }, onboarding: { done: false, next: 'repo', steps } } });
  assert.equal(list.kind, 'list');
  assert.ok(list.kind === 'list');
  assert.deepEqual(list.apps[0]!.envs.map((e) => [e.id, e.isDefault]), [
    ['prod', true],
    ['staging', false],
  ]);
  assert.equal(list.apps[0]!.envSummary, '2 environments');
  assert.deepEqual(list.repo, { label: 'a/b', tone: 'warn', status: 'Not in CI yet' });
  assert.equal(appCard({ ...app, environments: [], default_environment: null }).envSummary, 'No environments yet');
  assert.equal(appCard({ ...app, environments: [app.environments[0]!] }).envSummary, '1 environment');
  assert.deepEqual(repoLine(null), { label: 'No repo found', tone: 'mute', status: 'Not connected' });
  assert.equal(repoLine({ remote: 'git.internal/r', provider: 'other', slug: null, ci: true }).label, 'git.internal/r');
  assert.equal(hostOf('https://staging.shop.test:8443/x'), 'staging.shop.test:8443');
  assert.equal(hostOf('not a url'), 'not a url');
});

test('the pages load their scripts as files and draw API text as text, never as HTML', () => {
  const read = (p: string) => readFileSync(join('web/src', p), 'utf8');
  const apps = read('pages/apps/index.astro');
  const onboarding = read('pages/onboarding/index.astro');
  assert.match(apps, /<script src="\.\.\/\.\.\/components\/apps\/apps-page\.ts"><\/script>/);
  assert.match(onboarding, /<script src="\.\.\/\.\.\/components\/onboarding\/onboarding-page\.ts"><\/script>/);
  for (const state of ['loading', 'empty', 'error', 'list']) assert.match(apps, new RegExp(`data-state="${state}"`), state);
  for (const step of ['app', 'environments', 'repo']) assert.match(onboarding, new RegExp(`<Step id="${step}"`), step);
  for (const f of ['components/apps/apps-page.ts', 'components/onboarding/onboarding-page.ts', 'components/shell/dom.ts']) {
    assert.doesNotMatch(read(f), /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\.style\./, f);
  }
  assert.match(read('components/shell/dom.ts'), /k === 'style' \|\| k\.startsWith\('on'\)/);
  assert.match(read('layouts/App.astro'), /import '\.\.\/components\/shell\/shell\.css';/);
});

test('global classes from the shell, apps and onboarding CSS never reuse a kaas.team base.css class name', () => {
  const classes = (css: string) => new Set([...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/\.([a-z][\w-]*)/gi)].map((m) => m[1] as string));
  const base = classes(readFileSync('web/src/vendor/kaas/base.css', 'utf8'));
  for (const f of ['components/shell/shell.css', 'components/apps/apps.css', 'components/onboarding/onboarding.css']) {
    // `.shell` and `.app` are the A17 layout's own names, which shell.css styles on purpose.
    const own = [...classes(readFileSync(join('web/src', f), 'utf8'))].filter((c) => !['shell', 'app', 'primary', 'dot', 'ok', 'warn', 'bad', 'info'].includes(c));
    assert.deepEqual(own.filter((c) => base.has(c)), [], f);
  }
  assert.match(readFileSync('web/src/components/shell/shell.css', 'utf8'), /body\.app > \.shell \{\n  padding: 0;/, 'the marketing window frame is undone on the app shell');
});
