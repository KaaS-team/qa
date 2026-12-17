// Mobile builds (ticket B09): the two /api/v1/mobile routes over a real workspace, the page logic the browser runs,
// and the page source rules. Runs without Astro or a browser; web.yml builds the pages.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { routeApi } from '../src/dashboard/api/index.ts';
import { listDevices, platformOf as serverPlatformOf, targetOf } from '../src/dashboard/api/routes/mobile.ts';
import { createStore } from '../src/dashboard/data.ts';
import { route } from '../src/dashboard/server.ts';
import {
  currentShot,
  devicesFor,
  formatBytes,
  pickBuild,
  platformOf,
  runCommands,
  runHref,
  runIdFrom,
  runLabel,
  sha256Hex,
  shellQuote,
  shouldPoll,
  type Build,
  type CaseView,
  type Device,
  type RunDetail,
} from '../web/src/components/mobile/model.ts';

const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), 'kaas-mobile-'));
  const s = (...p: string[]) => join(root, '.kaas-qa', ...p);
  mkdirSync(s('mobile', 'builds'), { recursive: true });
  writeFileSync(s('mobile', 'builds', 'shop-1.2.apk'), Buffer.alloc(2048));
  writeFileSync(s('mobile', 'builds', 'Shop.ipa'), Buffer.alloc(10));
  writeFileSync(s('mobile', 'builds', 'notes.txt'), 'not a build');
  utimesSync(s('mobile', 'builds', 'Shop.ipa'), new Date('2026-01-01T00:00:00Z'), new Date('2026-01-01T00:00:00Z'));
  utimesSync(s('mobile', 'builds', 'shop-1.2.apk'), new Date('2026-02-01T00:00:00Z'), new Date('2026-02-01T00:00:00Z'));
  writeFileSync(
    s('mobile', 'devices.json'),
    JSON.stringify([
      { id: 'emulator-5554', name: 'Pixel 8', platform: 'android', kind: 'emulator' },
      { id: 'A1B2-C3', platform: 'ios' },
      { id: 'emulator-5554', name: 'Duplicate', platform: 'android' },
      { id: 'bad id; rm -rf', platform: 'android' },
      { id: 'tv-1', platform: 'tizen' },
      'nonsense',
    ]),
  );
  mkdirSync(s('runs'), { recursive: true });
  const run = (id: string, extra: Record<string, unknown>) =>
    writeFileSync(
      s('runs', `${id}.json`),
      JSON.stringify({ schema: 'run.v1', id, trigger: 'manual', commit: 'abcdef1', cache_mode: 'replay', ...extra }),
    );
  run('run-m1', {
    mode: 'mobile',
    target_url: 'https://mobile.invalid/emulator-5554',
    started_at: '2026-03-01T10:00:00Z',
    ended_at: '2026-03-01T10:01:00Z',
    cases: [
      { test_id: 'checkout', status: 'failed', duration_ms: 4200 },
      { test_id: 'login', status: 'passed', duration_ms: 900 },
    ],
  });
  run('run-m2', { mode: 'mobile', target_url: 'https://mobile.invalid/com.shop.app', started_at: '2026-03-02T10:00:00Z', cases: [{ test_id: 'login', status: 'running' }] });
  run('run-w1', { target_url: 'https://shop.example', started_at: '2026-03-03T10:00:00Z', ended_at: '2026-03-03T10:00:05Z', cases: [{ test_id: 'home', status: 'passed' }] });
  mkdirSync(s('evidence', 'run-m1', 'shots'), { recursive: true });
  writeFileSync(s('evidence', 'run-m1', 'shots', '0.png'), PNG);
  writeFileSync(s('evidence', 'run-m1', 'shots', '1.png'), PNG);
  const step = (index: number, text: string, shot?: string) => ({ index, text, started_at: '2026-03-01T10:00:00Z', duration_ms: 300, console: [], network: [], ...(shot ? { screenshot_path: shot } : {}) });
  writeFileSync(
    s('evidence', 'run-m1', 'checkout.json'),
    JSON.stringify({ schema: 'evidence.v1', run_id: 'run-m1', test_id: 'checkout', steps: [step(0, 'Open the cart', 'shots/0.png'), step(1, 'Tap Pay', 'shots/1.png'), step(2, 'See the receipt')] }),
  );
  writeFileSync(s('runs', 'run-m1.messages.json'), JSON.stringify({ checkout: 'checkout: the receipt never showed' }));
  return root;
}

const root = workspace();
const store = createStore(root);

test('GET /api/v1/mobile lists builds, devices that parse, and only mobile runs', async () => {
  const r = await routeApi(store, 'GET', '/api/v1/mobile');
  assert.equal(r.status, 200);
  const body = r.body as { builds: Build[]; devices: Device[]; runs: { id: string; target: string; running: boolean; passed: number; total: number }[] };
  assert.deepEqual(
    body.builds.map((b) => [b.name, b.platform, b.bytes, b.path]),
    [
      ['shop-1.2.apk', 'android', 2048, '.kaas-qa/mobile/builds/shop-1.2.apk'],
      ['Shop.ipa', 'ios', 10, '.kaas-qa/mobile/builds/Shop.ipa'],
    ],
  );
  assert.deepEqual(body.devices, [
    { id: 'emulator-5554', name: 'Pixel 8', platform: 'android', kind: 'emulator' },
    { id: 'A1B2-C3', name: 'A1B2-C3', platform: 'ios', kind: 'simulator' },
  ]);
  assert.deepEqual(
    body.runs.map((x) => [x.id, x.target, x.running, x.passed, x.total]),
    [
      ['run-m2', 'com.shop.app', true, 0, 1],
      ['run-m1', 'emulator-5554', false, 1, 2],
    ],
  );
});

test('GET /api/v1/mobile is empty, not an error, for a workspace with no mobile folder', async () => {
  const empty = createStore(mkdtempSync(join(tmpdir(), 'kaas-mobile-empty-')));
  assert.deepEqual((await routeApi(empty, 'GET', '/api/v1/mobile')).body, { builds: [], devices: [], runs: [] });
  const broken = mkdtempSync(join(tmpdir(), 'kaas-mobile-broken-'));
  mkdirSync(join(broken, '.kaas-qa', 'mobile'), { recursive: true });
  writeFileSync(join(broken, '.kaas-qa', 'mobile', 'devices.json'), '{not json');
  assert.deepEqual(listDevices(broken), []);
  writeFileSync(join(broken, '.kaas-qa', 'mobile', 'devices.json'), JSON.stringify({ devices: [{ id: 'd1', platform: 'android', kind: 'device' }] }));
  assert.deepEqual(listDevices(broken), [{ id: 'd1', name: 'd1', platform: 'android', kind: 'device' }]);
});

test('GET /api/v1/mobile/runs/:id gives each step with a screenshot url the dashboard serves', async () => {
  const r = await routeApi(store, 'GET', '/api/v1/mobile/runs/run-m1');
  assert.equal(r.status, 200);
  const d = r.body as RunDetail;
  assert.equal(d.run.id, 'run-m1');
  assert.equal(d.run.target, 'emulator-5554');
  assert.equal(d.run.running, false);
  const checkout = d.cases.find((c) => c.test_id === 'checkout') as CaseView;
  assert.equal(checkout.status, 'failed');
  assert.equal(checkout.message, 'checkout: the receipt never showed');
  assert.deepEqual(
    checkout.steps.map((s) => [s.index, s.text, s.screenshot]),
    [
      [0, 'Open the cart', '/files?run=run-m1&test=checkout&path=shots%2F0.png'],
      [1, 'Tap Pay', '/files?run=run-m1&test=checkout&path=shots%2F1.png'],
      [2, 'See the receipt', null],
    ],
  );
  const login = d.cases.find((c) => c.test_id === 'login') as CaseView;
  assert.deepEqual([login.message, login.steps], [null, []]);
  const file = route(store, 'GET', checkout.steps[1]!.screenshot as string);
  assert.equal(file.status, 200);
  assert.deepEqual(Buffer.from(file.body as Buffer), PNG);
});

test('the run route answers 404 for a web run, a missing run and a bad id, and running for an open run', async () => {
  assert.equal((await routeApi(store, 'GET', '/api/v1/mobile/runs/run-w1')).status, 404);
  assert.equal((await routeApi(store, 'GET', '/api/v1/mobile/runs/nope')).status, 404);
  assert.equal((await routeApi(store, 'GET', '/api/v1/mobile/runs/..%2F..%2Fetc')).status, 404);
  const open = (await routeApi(store, 'GET', '/api/v1/mobile/runs/run-m2')).body as RunDetail;
  assert.equal(open.run.running, true);
  assert.equal(shouldPoll(open), true);
  assert.equal((await routeApi(store, 'POST', '/api/v1/mobile')).status, 405);
});

test('platform comes from the file name, the same way on the server and in the browser', () => {
  for (const [f, p] of [['a.apk', 'android'], ['A.AAB', 'android'], ['b.ipa', 'ios'], ['C.app', 'ios'], ['c.app.zip', 'ios'], ['d.zip', undefined], ['e.exe', undefined]] as const) {
    assert.equal(platformOf(f), p, f);
    assert.equal(serverPlatformOf(f), p, f);
  }
  assert.equal(targetOf({ target_url: 'https://mobile.invalid/My%20Phone' } as never), 'My Phone');
  assert.equal(targetOf({ target_url: 'https://shop.example/' } as never), 'https://shop.example/');
});

test('a picked build stays local and the commands copy it into the workspace before the run', () => {
  assert.match((pickBuild({ name: 'virus.exe', size: 1 }) as { error: string }).error, /not an app build/);
  assert.match((pickBuild({ name: '.hidden.apk', size: 1 }) as { error: string }).error, /not a plain file name/);
  const b = pickBuild({ name: "Shop App's 1.2.apk", size: 5 * 1024 * 1024, lastModified: 0 }) as Build;
  assert.deepEqual([b.platform, b.local, b.path], ['android', true, ".kaas-qa/mobile/builds/Shop App's 1.2.apk"]);
  const pixel: Device = { id: 'emulator-5554', name: 'Pixel', platform: 'android', kind: 'emulator' };
  const iphone: Device = { id: 'A1B2', name: 'iPhone', platform: 'ios', kind: 'simulator' };
  assert.deepEqual(runCommands({ build: b, device: pixel, tests: ' qa/checkout ' }).lines, [
    `mkdir -p .kaas-qa/mobile/builds && cp 'Shop App'\\''s 1.2.apk' '.kaas-qa/mobile/builds/Shop App'\\''s 1.2.apk'`,
    `kaas-qa mobile qa/checkout --device emulator-5554 --app '.kaas-qa/mobile/builds/Shop App'\\''s 1.2.apk'`,
  ]);
  const inWorkspace: Build = { name: 'shop.apk', platform: 'android', bytes: 1, modified: '', path: '.kaas-qa/mobile/builds/shop.apk' };
  assert.deepEqual(runCommands({ build: inWorkspace, device: pixel }), { lines: ['kaas-qa mobile qa --device emulator-5554 --app .kaas-qa/mobile/builds/shop.apk'], missing: [] });
  assert.deepEqual(runCommands({}).missing, ['a build', 'a device']);
  assert.deepEqual(runCommands({ build: inWorkspace, device: iphone }), { lines: [], missing: ['an Android device for this build'] });
  assert.deepEqual(devicesFor([pixel, iphone], inWorkspace), [pixel]);
  assert.deepEqual(devicesFor([pixel, iphone]), [pixel, iphone]);
  assert.equal(shellQuote('$(reboot)'), `'$(reboot)'`);
});

test('the run view shows the asked step, else the latest screenshot, and labels runs in one word', () => {
  const c: CaseView = {
    test_id: 't',
    status: 'running',
    duration_ms: null,
    message: null,
    steps: [
      { index: 0, text: 'a', started_at: '', duration_ms: 1, screenshot: '/files?0' },
      { index: 1, text: 'b', started_at: '', duration_ms: 1, screenshot: '/files?1' },
      { index: 2, text: 'c', started_at: '', duration_ms: 1, screenshot: null },
    ],
  };
  assert.equal(currentShot(c)?.index, 1);
  assert.equal(currentShot(c, 0)?.index, 0);
  assert.equal(currentShot(c, 2)?.index, 1);
  assert.equal(currentShot({ ...c, steps: [] }), undefined);
  const row = { id: 'r', status: 'finished', started_at: '', ended_at: '', total: 2, passed: 2, failed: 0, target: 'd', running: false };
  assert.deepEqual(runLabel(row), { label: 'Passed', tone: 'pass' });
  assert.deepEqual(runLabel({ ...row, failed: 1 }), { label: '1 failed', tone: 'fail' });
  assert.deepEqual(runLabel({ ...row, running: true }), { label: 'Running', tone: 'wait' });
  assert.equal(shouldPoll({ run: row, cases: [] }), false);
  assert.equal(shouldPoll(undefined), false);
  assert.equal(runHref('run-1'), '/mobile/run/?id=run-1');
  assert.equal(runIdFrom('?id=run-1'), 'run-1');
  assert.equal(runIdFrom('?id=../x'), undefined);
  assert.equal(runIdFrom(''), undefined);
  assert.deepEqual([formatBytes(0), formatBytes(512), formatBytes(2048), formatBytes(5 * 1024 * 1024)], ['', '512 B', '2.0 KB', '5.0 MB']);
});

test('a build is hashed in the browser with SHA-256', async () => {
  assert.equal(await sha256Hex(new TextEncoder().encode('abc').buffer as ArrayBuffer), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('the pages read the API through the shared client, draw text as text and load scripts as files', () => {
  const page = readFileSync('web/src/pages/mobile/index.astro', 'utf8');
  assert.match(page, /export const nav = \{ label: 'Mobile', order: 80, icon: 'layers' \}/);
  assert.match(page, /<script src="\.\.\/\.\.\/components\/mobile\/overview\.ts"><\/script>/);
  assert.match(readFileSync('web/src/pages/mobile/run/index.astro', 'utf8'), /<script src="\.\.\/\.\.\/\.\.\/components\/mobile\/watch\.ts"><\/script>/);
  for (const f of ['overview.ts', 'watch.ts', 'dom.ts']) {
    const src = readFileSync(join('web/src/components/mobile', f), 'utf8');
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/, f);
    assert.doesNotMatch(src, /\bfetch\(/, `${f} fetches outside lib/api.ts`);
  }
  assert.match(readFileSync('web/src/components/mobile/overview.ts', 'utf8'), /getJson<Overview>\('mobile'\)/);
  assert.match(readFileSync('web/src/components/mobile/watch.ts', 'utf8'), /getJson<RunDetail>\(`mobile\/runs\//);
});
