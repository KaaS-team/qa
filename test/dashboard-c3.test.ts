// Dashboard setup, app map and schedules (C3): every page renders from the demo and from an empty
// workspace, forms write kaas-qa.config.json and .kaas-qa/schedules.json and keep other keys, a pasted
// secret is refused and never shown back, posts from another site are refused, and the cron maths holds.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createStore, route, seedDemo, startDashboard, type Store } from '../src/dashboard/index.ts';
import { SCREENS } from '../src/dashboard/screens.ts';
import { formToken } from '../src/dashboard/pages/setup-form.ts';
import { routePost, sameSite } from '../src/dashboard/pages/setup-post.ts';
import { parseOverrides, readSetup } from '../src/dashboard/pages/setup-config.ts';
import { describeCron, nextRun, nextRuns, parseCron } from '../src/dashboard/pages/schedules-cron.ts';
import { cronFor, schedulesListPage, until } from '../src/dashboard/pages/schedules-page.ts';
import { readMap } from '../src/dashboard/pages/map-data.ts';

const tmp = (p: string) => mkdtempSync(join(tmpdir(), `kaas-c3-${p}-`));
const demoStore = () => {
  const root = tmp('demo');
  seedDemo(root);
  return createStore(root);
};
const demo = demoStore();
const empty = createStore(tmp('empty'));
const get = (store: Store, url: string) => {
  const r = route(store, 'GET', url);
  return { status: r.status, body: String(r.body) };
};

const SAME = { host: '127.0.0.1:4410', origin: 'http://127.0.0.1:4410', 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' };
const post = (store: Store, url: string, fields: Record<string, string | string[]>, headers: Record<string, string> = SAME) => {
  const q = new URLSearchParams();
  q.set('_token', formToken(store));
  for (const [k, v] of Object.entries(fields)) for (const x of Array.isArray(v) ? v : [v]) q.append(k, x);
  return routePost(store, { url, body: q.toString(), headers });
};
const config = (store: Store) => JSON.parse(readFileSync(join(store.root, 'kaas-qa.config.json'), 'utf8'));
const schedules = (store: Store) => JSON.parse(readFileSync(join(store.root, '.kaas-qa', 'schedules.json'), 'utf8'));

const PAGES = ['/setup', '/setup/app', '/setup/environments', '/setup/environments?edit=staging', '/setup/logins', '/setup/logins?edit=admin', '/setup/inbox', '/map', '/map?show=gaps', '/map?show=covered', '/schedules', '/schedules/new', '/schedules/nightly', '/schedules/weekly-full'];

test('every setup, map and schedule page renders from the demo with one h1, main, no script, no inline style, no em dash', () => {
  for (const url of PAGES) {
    const r = get(demo, url);
    assert.equal(r.status, 200, url);
    assert.equal(r.body.match(/<h1>/g)?.length, 1, `${url}: one h1`);
    assert.match(r.body, /<main class="ui-main" id="main">/);
    assert.doesNotMatch(r.body, /<script|style="/i, `${url}: no script, no inline style`);
    assert.doesNotMatch(r.body, /\u2014/, `${url}: no em dash`);
    assert.doesNotMatch(r.body, /\b(model|tokens?|spend|claude|anthropic)\b/i, `${url}: no model, token or spend words`);
  }
});

test('every page renders from an empty workspace with a real empty state', () => {
  const setup = get(empty, '/setup');
  assert.match(setup.body, /Set up your project/);
  assert.match(setup.body, /0 of 4 steps done/);
  assert.match(setup.body, /Start with your app/);
  assert.match(get(empty, '/setup/environments').body, /No environments yet/);
  assert.match(get(empty, '/setup/logins').body, /No test logins yet/);
  assert.match(get(empty, '/setup/inbox').body, /Turn on inbox/);
  const map = get(empty, '/map');
  assert.equal(map.status, 200);
  assert.match(map.body, /No map yet/);
  assert.match(map.body, /kaas-qa explore/);
  assert.match(map.body, /Set your app URL first/);
  assert.match(get(empty, '/schedules').body, /No schedules yet/);
  assert.match(get(empty, '/schedules/new').body, /No tests in qa\/ yet/);
  assert.equal(get(empty, '/schedules/nope').status, 404);
});

test('the setup overview shows each step done with what is configured', () => {
  const r = get(demo, '/setup').body;
  assert.match(r, /All four steps are done/);
  assert.match(r, /Acme Shop/);
  assert.match(r, /Production, Staging, Pull request previews/);
  assert.match(r, /2 logins, two-factor on 1/);
  assert.match(r, /Mailpit/);
  assert.equal(r.match(/>Done</g)?.length, 4);
});

test('the app step writes the app and keeps other config keys', () => {
  const s = createStore(tmp('app'));
  writeFileSync(join(s.root, 'kaas-qa.config.json'), JSON.stringify({ model: { provider: 'claude-cli' }, coverage: { a11y: { failOn: 'serious' } } }));
  const r = post(s, '/setup/app', { name: 'Shop', url: 'https://shop.example.com/' });
  assert.deepEqual(r, { status: 303, location: '/setup/environments?saved=app' });
  const c = config(s);
  assert.deepEqual(c.app, { name: 'Shop', url: 'https://shop.example.com' });
  assert.deepEqual(c.model, { provider: 'claude-cli' });
  assert.deepEqual(c.coverage, { a11y: { failOn: 'serious' } });
  assert.match(get(s, '/setup/environments?saved=app').body, /App saved/);
  // The environment form offers the app URL as the first environment.
  assert.match(get(s, '/setup/environments').body, /value="https:\/\/shop\.example\.com"/);

  const bad = post(s, '/setup/app', { name: 'Shop', url: 'shop.example.com' });
  assert.equal(bad.status, 400);
  assert.ok('page' in bad);
  assert.match(String(bad.page.body), /aria-invalid="true"/);
  assert.match(String(bad.page.body), /Enter a full URL/);
  const creds = post(s, '/setup/app', { url: 'https://user:pw@shop.example.com' });
  assert.equal(creds.status, 400);
});

test('environments: add with overrides, one default, edit, remove', () => {
  const s = createStore(tmp('env'));
  assert.equal(post(s, '/setup/environments', { name: 'Staging EU', url: 'https://staging.example.com', default: 'yes', overrides: 'signup.name = Ada\n# note\ncard.number = 4000' }).status, 303);
  assert.equal(post(s, '/setup/environments', { name: 'Production', url: 'https://example.com', default: 'yes' }).status, 303);
  let c = config(s);
  assert.deepEqual(c.environments.map((e: { id: string; default?: boolean }) => [e.id, !!e.default]), [['staging-eu', false], ['production', true]]);
  assert.deepEqual(c.data.environments['staging-eu'], { signup: { name: 'Ada' }, card: { number: '4000' } });
  assert.deepEqual(readSetup(s.root).setup.data.sets, {});

  const dup = post(s, '/setup/environments', { name: 'Production', url: 'https://example.com' });
  assert.equal(dup.status, 400);
  const badLine = post(s, '/setup/environments', { name: 'QA', url: 'https://qa.example.com', overrides: 'not an override' });
  assert.ok('page' in badLine && /Line 1 is not in the form set\.key = value/.test(String(badLine.page.body)));

  assert.match(get(s, '/setup/environments?edit=staging-eu').body, /signup\.name = Ada/);
  assert.equal(post(s, '/setup/environments', { id: 'staging-eu', name: 'Staging EU', url: 'https://eu.staging.example.com', overrides: '' }).status, 303);
  c = config(s);
  assert.equal(c.environments[0].url, 'https://eu.staging.example.com');
  assert.equal(c.data.environments, undefined);

  assert.equal(post(s, '/setup/environments/staging-eu/remove', {}).status, 303);
  assert.deepEqual(config(s).environments.map((e: { id: string }) => e.id), ['production']);
  assert.equal(post(s, '/setup/environments/nope/remove', {}).status, 404);
});

test('test logins hold secret refs only, and a pasted secret is refused and never shown back', () => {
  const s = createStore(tmp('login'));
  post(s, '/setup/environments', { name: 'Staging', url: 'https://staging.example.com' });
  const secret = 'hunter2-Sup3r-s3cret';
  const r = post(s, '/setup/logins', { persona: 'Shopper', secret_ref: secret, totp_ref: 'JBSWY3DPEHPK3PXP' });
  assert.equal(r.status, 400);
  assert.ok('page' in r);
  const body = String(r.page.body);
  assert.doesNotMatch(body, /hunter2/);
  assert.doesNotMatch(body, /JBSWY3DPEHPK3PXP/);
  assert.match(body, /Never paste the secret itself here/);
  assert.equal(readSetup(s.root).exists, true);
  assert.deepEqual(readSetup(s.root).setup.logins, []);

  assert.equal(post(s, '/setup/logins', { persona: 'Store admin', secret_ref: 'QA_ADMIN_LOGIN', totp_ref: 'QA_ADMIN_TOTP', email: 'qa+admin@example.com', environments: ['staging', 'ghost'] }).status, 303);
  assert.deepEqual(config(s).logins, [{ id: 'store-admin', persona: 'Store admin', secret_ref: 'QA_ADMIN_LOGIN', totp_ref: 'QA_ADMIN_TOTP', email: 'qa+admin@example.com', environments: ['staging'] }]);
  assert.equal(post(s, '/setup/logins', { persona: 'Other', secret_ref: 'QA_X', totp_ref: 'QA_X' }).status, 400);
  assert.equal(post(s, '/setup/logins', { persona: 'Other', secret_ref: 'QA_OTHER', email: 'not-an-email' }).status, 400);
  const page = get(s, '/setup/logins').body;
  assert.match(page, /QA_ADMIN_TOTP/);
  assert.match(page, /Staging/);
  assert.equal(post(s, '/setup/logins/store-admin/remove', {}).status, 303);
  assert.deepEqual(config(s).logins, []);
});

test('logins exploration found are offered in setup and on the map until they are added', () => {
  const s = demoStore();
  writeFileSync(join(s.root, 'kaas-qa.config.json'), JSON.stringify({ app: { name: 'A', url: 'https://a.example.com' } }));
  assert.match(get(s, '/setup/logins').body, /Exploration found sign-in pages/);
  assert.match(get(s, '/setup/logins?persona=shopper&ref=QA_SHOPPER_LOGIN').body, /value="QA_SHOPPER_LOGIN"/);
  assert.match(get(s, '/map').body, /Add to setup/);
  post(s, '/setup/logins', { persona: 'shopper', secret_ref: 'QA_SHOPPER_LOGIN' });
  assert.doesNotMatch(get(s, '/setup/logins').body, /Exploration found sign-in pages/);
  assert.match(get(s, '/map').body, /In setup/);
});

test('inbox: mailpit or an HTTP endpoint with {to}, and it can be turned off', () => {
  const s = createStore(tmp('inbox'));
  assert.equal(post(s, '/setup/inbox', { provider: 'http', url: 'https://mail.example.com/latest' }).status, 400);
  assert.equal(post(s, '/setup/inbox', { provider: 'http', url: 'https://mail.example.com/latest?to={to}', header_ref: 'not a ref' }).status, 400);
  assert.equal(post(s, '/setup/inbox', { provider: 'http', url: 'https://mail.example.com/latest?to={to}', header_ref: 'KAAS_QA_INBOX_TOKEN', address: 'qa+{persona}@example.com' }).status, 303);
  assert.deepEqual(config(s).inbox, { provider: 'http', url: 'https://mail.example.com/latest?to={to}', header_ref: 'KAAS_QA_INBOX_TOKEN', address: 'qa+{persona}@example.com' });
  assert.equal(post(s, '/setup/inbox', { provider: 'http', url: 'https://mail.example.com/latest?to={to}', header_ref: 'GITHUB_TOKEN' }).status, 400);
  assert.equal(post(s, '/setup/inbox', { provider: 'mailpit', url: 'http://localhost:8025', header_ref: 'QA_INBOX_TOKEN' }).status, 303);
  assert.deepEqual(config(s).inbox, { provider: 'mailpit', url: 'http://localhost:8025' });
  assert.match(get(s, '/setup/inbox').body, /Open the latest email to/);
  assert.equal(post(s, '/setup/inbox/remove', {}).status, 303);
  assert.equal(config(s).inbox, undefined);
});

test('a config file that cannot be read shows an error and is never overwritten', () => {
  const s = createStore(tmp('broken'));
  writeFileSync(join(s.root, 'kaas-qa.config.json'), '{ not json');
  for (const url of ['/setup', '/setup/app', '/setup/environments', '/setup/logins', '/setup/inbox']) {
    assert.match(get(s, url).body, /The config file cannot be read/, url);
  }
  const r = post(s, '/setup/app', { url: 'https://example.com' });
  assert.equal(r.status, 400);
  assert.equal(readFileSync(join(s.root, 'kaas-qa.config.json'), 'utf8'), '{ not json');
});

test('posts from another site, a rebound host, without the token or as JSON are refused', () => {
  const s = createStore(tmp('csrf'));
  const tries: [Record<string, string>, string, number][] = [
    [{ ...SAME, 'sec-fetch-site': 'cross-site' }, formToken(s), 403],
    [{ ...SAME, origin: 'https://evil.example' }, formToken(s), 403],
    [{ ...SAME, host: 'evil.example:4410', origin: 'http://evil.example:4410' }, formToken(s), 403],
    [{ ...SAME, origin: 'null', 'sec-fetch-site': '' }, formToken(s), 403],
    [{ ...SAME, 'content-type': 'application/json' }, formToken(s), 415],
    [SAME, 'wrong-token-wrong-token-', 403],
  ];
  for (const [headers, token, status] of tries) {
    const r = routePost(s, { url: '/setup/app', body: new URLSearchParams({ _token: token, url: 'https://x.example.com' }).toString(), headers });
    assert.equal(r.status, status, JSON.stringify(headers));
  }
  assert.equal(readSetup(s.root).exists, false, 'nothing was written');
  // Browsers post Origin: null under no-referrer; Sec-Fetch-Site: same-origin is then the proof.
  assert.ok(sameSite({ url: '/', body: '', headers: { host: 'localhost:9', origin: 'null', 'sec-fetch-site': 'same-origin' } }));
  assert.ok(sameSite({ url: '/', body: '', headers: { host: 'qa.internal:9' }, hosts: ['qa.internal'] }));
  assert.equal(routePost(s, { url: '/issues', body: '', headers: SAME }).status, 405);
  assert.equal(post(s, '/setup/nope', {}).status, 404);
});

test('schedules: create from a form, then pause, resume and remove', () => {
  const s = demoStore();
  const now = new Date('2026-11-26T10:00:00Z');
  const bad = routePost(s, { url: '/schedules', body: new URLSearchParams({ _token: formToken(s), name: '', freq: 'custom', cron: 'nightly', environment: 'staging' }).toString(), headers: SAME }, now);
  assert.equal(bad.status, 400);
  assert.ok('page' in bad && /3 things to fix/.test(String(bad.page.body)));
  const noTests = post(s, '/schedules', { name: 'Smoke', freq: 'daily', time: '04:30', environment: 'staging' });
  assert.equal(noTests.status, 400);
  const ok = post(s, '/schedules', { name: 'Login watch', kind: 'monitor', freq: 'every-15', environment: 'production', tests: ['login-email', 'ghost'] });
  assert.deepEqual(ok, { status: 303, location: '/schedules/login-watch?saved=created' });
  const made = schedules(s).find((x: { id: string }) => x.id === 'login-watch');
  assert.deepEqual(made, { id: 'login-watch', name: 'Login watch', kind: 'monitor', cron: '*/15 * * * *', target_url: 'https://acme-shop.test', tests: ['login-email'], enabled: true, environment: 'production' });
  assert.equal(post(s, '/schedules', { name: 'Login watch', freq: 'weekly', time: '7:05', day: 'Friday', environment: 'other', url: 'https://other.example.com', tests: ['login-email'] }).status, 303);
  assert.equal(schedules(s).find((x: { id: string }) => x.id === 'login-watch-2').cron, '5 7 * * 5');

  const detail = get(s, '/schedules/login-watch?saved=created').body;
  assert.match(detail, /Schedule created/);
  assert.match(detail, /Every 15 minutes/);
  assert.match(detail, /Next runs/);

  assert.deepEqual(post(s, '/schedules/login-watch/pause', { _back: 'detail' }), { status: 303, location: '/schedules/login-watch?saved=paused' });
  assert.equal(schedules(s).find((x: { id: string }) => x.id === 'login-watch').enabled, false);
  assert.match(get(s, '/schedules/login-watch').body, /Resume the schedule to see its next runs/);
  assert.deepEqual(post(s, '/schedules/login-watch/resume', {}), { status: 303, location: '/schedules?saved=resumed' });
  assert.equal(schedules(s).find((x: { id: string }) => x.id === 'login-watch').enabled, true);
  assert.equal(post(s, '/schedules/login-watch/remove', {}).status, 303);
  assert.equal(schedules(s).some((x: { id: string }) => x.id === 'login-watch'), false);
  assert.equal(post(s, '/schedules/nope/pause', {}).status, 404);
  assert.equal(post(s, '/schedules/nightly/explode', {}).status, 404);
});

test('the schedules list shows the next run, paused state and environment names', () => {
  const now = new Date('2026-11-26T10:07:00Z');
  const body = String(schedulesListPage(demo, () => '', now).body);
  assert.match(body, /26 Nov 10:15/);
  assert.match(body, /in 8 min/);
  assert.match(body, /Checkout monitor, in 8 min/);
  assert.match(body, /Every day at 03:00/);
  assert.match(body, /Pull request previews/);
  assert.match(body, />Paused</);
  assert.match(body, />Resume</);
});

test('a broken schedules file shows an error, hides the actions and is never overwritten', () => {
  const s = createStore(tmp('sched-broken'));
  mkdirSync(join(s.root, '.kaas-qa'), { recursive: true });
  writeFileSync(join(s.root, '.kaas-qa', 'schedules.json'), '{"oops":');
  const page = get(s, '/schedules').body;
  assert.match(page, /Schedules cannot be read/);
  assert.doesNotMatch(page, /New schedule/);
  assert.equal(post(s, '/schedules', { name: 'X', freq: 'hourly', environment: 'other', url: 'https://x.example.com' }).status, 400);
  assert.equal(readFileSync(join(s.root, '.kaas-qa', 'schedules.json'), 'utf8'), '{"oops":');
});

test('cron: parse, next runs in UTC, either day field matches, plain English', () => {
  assert.equal(parseCron('* * *'), undefined);
  assert.equal(parseCron('61 * * * *'), undefined);
  assert.equal(parseCron('5-1 * * * *'), undefined);
  assert.ok(parseCron('0 9 * * 7'));
  const at = new Date('2026-11-26T10:07:30Z');
  assert.equal(nextRun('*/15 * * * *', at)?.toISOString(), '2026-11-26T10:15:00.000Z');
  assert.equal(nextRun('0 3 * * *', at)?.toISOString(), '2026-11-27T03:00:00.000Z');
  assert.equal(nextRun('0 6 * * 1', at)?.toISOString(), '2026-11-30T06:00:00.000Z');
  assert.equal(nextRun('30 9 * * 1-5', new Date('2026-11-27T10:00:00Z'))?.toISOString(), '2026-11-30T09:30:00.000Z');
  assert.equal(nextRun('0 0 1 1 *', at)?.toISOString(), '2027-01-01T00:00:00.000Z');
  // The search looks one year ahead, so a leap day more than a year away reads as no upcoming run.
  assert.equal(nextRun('0 0 29 2 *', at), undefined);
  // Day of month 1 or any Monday: standard cron reads restricted day fields with OR.
  assert.equal(nextRun('0 0 1 * 1', at)?.toISOString(), '2026-11-30T00:00:00.000Z');
  assert.equal(nextRun('0 0 31 2 *', at), undefined);
  assert.deepEqual(nextRuns('0 */12 * * *', at, 3).map((d) => d.toISOString()), ['2026-11-26T12:00:00.000Z', '2026-11-27T00:00:00.000Z', '2026-11-27T12:00:00.000Z']);
  assert.equal(describeCron('*/15 * * * *'), 'Every 15 minutes');
  assert.equal(describeCron('0 * * * *'), 'Every hour');
  assert.equal(describeCron('0 3 * * *'), 'Every day at 03:00');
  assert.equal(describeCron('30 9 * * 1-5'), 'Weekdays at 09:30');
  assert.equal(describeCron('0 6 * * 1'), 'Every Monday at 06:00');
  assert.equal(describeCron('0 6 1 * *'), 'Custom');
  assert.equal(describeCron('nope'), 'Not a valid schedule');
  assert.deepEqual(cronFor('daily', '25:00', '', ''), { error: { field: 'time', message: 'Enter a time like 03:00, in UTC.' } });
  assert.deepEqual(cronFor('custom', '', '', ' 0  3 * * * '), { cron: '0 3 * * *' });
  assert.equal(until(new Date(at.getTime() + 26 * 3600e3), at), 'in 1 day');
  assert.equal(until(new Date(at.getTime() + 125 * 60e3), at), 'in 2 h 5 min');
});

test('the app map joins features to tests and marks gaps, routes and logins', () => {
  const m = readMap(demo);
  assert.deepEqual(m.features.filter((f) => !f.tests.length).map((f) => f.id).sort(), ['returns', 'wishlist']);
  assert.deepEqual(m.features.find((f) => f.id === 'checkout')?.tests.map((t) => t.id), ['checkout-card']);
  assert.equal(m.features.find((f) => f.id === 'returns')?.needsLogin, true);
  assert.deepEqual(m.orphans, ['home']);
  const page = get(demo, '/map').body;
  assert.match(page, /60%/);
  assert.match(page, /3 of 5 features/);
  assert.match(page, /2 behind sign-in, 1 with no feature/);
  assert.match(page, /From Home: Select Checkout/);
  assert.match(page, /href="\/cases\/checkout-card"/);
  const gaps = get(demo, '/map?show=gaps').body;
  assert.match(gaps, /Returns/);
  assert.doesNotMatch(gaps, />A shopper pays by card</);
  assert.match(gaps, /aria-current="page">Gaps/);
});

test('a broken knowledge graph shows an error state on the map', () => {
  const s = createStore(tmp('map-broken'));
  mkdirSync(join(s.root, '.kaas-qa', 'knowledge'), { recursive: true });
  writeFileSync(join(s.root, '.kaas-qa', 'knowledge', 'app.json'), '{"schema":"knowledge.v1"}');
  const page = get(s, '/map').body;
  assert.match(page, /The app map cannot be shown/);
  assert.match(page, /Rebuild the map/);
});

test('data overrides parse as set.key = value lines', () => {
  assert.deepEqual(parseOverrides('a.b = 1\n\n# c\nx.y=two words'), { value: { a: { b: '1' }, x: { y: 'two words' } } });
  assert.equal(parseOverrides('a.b = 1\nbroken').badLine, 2);
});

test('nav links setup and the app map, and the screenshot list covers every new screen', () => {
  const body = get(demo, '/map').body;
  assert.match(body, /<a href="\/map" aria-current="page">App map/);
  assert.match(body, /<a href="\/setup">Setup/);
  const names = new Set(SCREENS.map((s) => s.name));
  for (const n of ['setup', 'empty-setup', 'setup-app-error', 'setup-environments', 'setup-logins', 'setup-logins-error', 'setup-inbox', 'map', 'map-gaps', 'empty-map', 'schedules', 'schedules-new', 'schedules-new-error', 'schedule', 'empty-schedules']) {
    assert.ok(names.has(n), n);
  }
});

test('over HTTP: a form posts, redirects and saves; GET stays read only elsewhere; big bodies are refused', async () => {
  const s = createStore(tmp('http'));
  const server = await startDashboard({ root: s.root, port: 0, log: () => {} });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const base = `http://127.0.0.1:${port}`;
  try {
    const form = await fetch(`${base}/setup/app`);
    assert.match(form.headers.get('content-security-policy') ?? '', /form-action 'self'/);
    const token = /name="_token" value="([^"]+)"/.exec(await form.text())?.[1] ?? '';
    const res = await fetch(`${base}/setup/app`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base },
      body: new URLSearchParams({ _token: token, name: 'Over HTTP', url: 'https://http.example.com' }),
    });
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), '/setup/environments?saved=app');
    assert.equal(config(s).app.name, 'Over HTTP');
    const refused = await fetch(`${base}/setup/app`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://evil.example' }, body: `_token=${token}&url=https://x.example.com` });
    assert.equal(refused.status, 403);
    assert.match(await refused.text(), /<h1>Form not accepted<\/h1>/);
    const big = await fetch(`${base}/setup/app`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base }, body: 'x='.padEnd(70 * 1024, 'a') });
    assert.equal(big.status, 413);
    assert.equal((await fetch(`${base}/runs`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base }, body: `_token=${token}` })).status, 405);
    assert.equal((await fetch(`${base}/runs`, { method: 'DELETE' })).status, 405);
  } finally {
    server.close();
  }
});
