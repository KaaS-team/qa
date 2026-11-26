// Dashboard: every screen renders from the demo and from an empty workspace, evidence files stay inside
// the bundle, errors carry no operator detail, the ee adapter matches the contract's conformance hashes,
// and the CSS uses only ui tokens.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import dashboardCommand from '../src/cli/commands/dashboard.ts';
import type { RunV1, VerdictV1 } from '../src/contracts/index.ts';
import { changesTested, createStore, handler, route, seedDemo, startDashboard, summarizeCases, type Store } from '../src/dashboard/index.ts';
import { canonical, chainHash, readAudit, verifyChain, type AuditEvent } from '../src/dashboard/ee.ts';

const tmp = (p: string) => mkdtempSync(join(tmpdir(), `kaas-dash-${p}-`));
const demoRoot = tmp('demo');
seedDemo(demoRoot);
const demo = createStore(demoRoot);
const get = (store: Store, url: string) => {
  const r = route(store, 'GET', url);
  return { status: r.status, body: String(r.body), type: r.type };
};

const PAGES = [
  '/',
  '/runs',
  '/runs?status=failed',
  '/runs?status=passed',
  '/runs?status=running',
  '/runs/run-0042',
  '/runs/run-0043',
  '/runs/run-0042/cases/checkout-card',
  '/runs/run-0042/cases/checkout-card?step=2',
  '/runs/run-0043/cases/search-products',
  '/cases',
  '/cases/checkout-card',
  '/issues',
  '/issues?status=all',
  '/issues/issue-1',
  '/coverage',
  '/schedules',
  '/admin/users',
  '/admin/roles',
  '/admin/audit',
  '/admin/audit?outcome=deny',
];

test('every screen renders from the demo workspace with one h1, a main landmark and no script or inline style', () => {
  for (const url of PAGES) {
    const r = get(demo, url);
    assert.equal(r.status, 200, url);
    assert.match(r.type, /text\/html/);
    assert.equal(r.body.match(/<h1>/g)?.length, 1, `${url}: one h1`);
    assert.match(r.body, /<html lang="en">/);
    assert.match(r.body, /<main class="ui-main" id="main">/);
    assert.match(r.body, /href="#main">Skip to content</);
    assert.doesNotMatch(r.body, /<script|style="/i, `${url}: no script, no inline style`);
  }
});

test('every screen renders from an empty workspace with its empty state', () => {
  const store = createStore(tmp('empty'));
  for (const url of PAGES.filter((u) => !/run-00|issue-1|checkout-card/.test(u))) {
    const r = get(store, url);
    assert.equal(r.status, 200, url);
  }
  assert.match(get(store, '/runs').body, /No runs yet/);
  assert.match(get(store, '/issues').body, /No open issues/);
  assert.match(get(store, '/coverage').body, /No verdicts yet/);
  assert.match(get(store, '/schedules').body, /No schedules yet/);
  assert.match(get(store, '/admin/users').body, /No users yet/);
  assert.match(get(store, '/admin/audit').body, /No audit events yet/);
  assert.equal(get(store, '/runs/run-0042').status, 404);
});

test('runs list, filters and the run page show what broke', () => {
  const runs = get(demo, '/runs').body;
  for (const id of ['run-0039', 'run-0040', 'run-0041', 'run-0042', 'run-0043']) assert.match(runs, new RegExp(id));
  const failed = get(demo, '/runs?status=failed').body;
  assert.match(failed, /run-0042/);
  assert.doesNotMatch(failed, /run-0040/);
  const run = get(demo, '/runs/run-0042').body;
  assert.match(run, /What broke <span class="ui-muted ui-num">1 of 4<\/span>/);
  assert.match(run, /payment request failed with status 502/);
  assert.match(run, /href="\/runs\/run-0042\/cases\/checkout-card">Replay/);
});

test('the evidence viewer shows steps, the screenshot, console, network and the trace link', () => {
  const body = get(demo, '/runs/run-0042/cases/checkout-card').body;
  assert.match(body, /Step 1: <\/span>Open the home page/);
  assert.match(body, /aria-current="step">\n<span class="dash-replay-n" aria-hidden="true">5<\/span>\n<span class="dash-replay-text"><span class="ui-visually-hidden">Step 5: <\/span>Confirm the order/);
  assert.match(body, /<img src="\/files\?run=run-0042&amp;test=checkout-card&amp;path=checkout-card-step-5\.png"/);
  assert.match(body, /TypeError: card\.validate is not a function/);
  const net = get(demo, '/runs/run-0042/cases/checkout-card?tab=network').body;
  assert.match(net, /data-status="fail">502/);
  assert.match(net, /\/api\/payments\?…/, 'query strings are hidden');
  assert.doesNotMatch(net, /session=redacted/);
  assert.match(get(demo, '/runs/run-0042/cases/checkout-card?tab=trace').body, /Download trace/);
  const step2 = get(demo, '/runs/run-0042/cases/checkout-card?step=2').body;
  assert.match(step2, /aria-current="step">\n<span class="dash-replay-n" aria-hidden="true">2<\/span>\n<span class="dash-replay-text"><span class="ui-visually-hidden">Step 2: <\/span>Add the blue mug/);
  assert.match(step2, /checkout-card-step-2\.png/);
});

test('files are served only when the bundle names them and they sit inside the workspace', () => {
  const ok = route(demo, 'GET', '/files?run=run-0042&test=checkout-card&path=checkout-card-step-1.png');
  assert.equal(ok.status, 200);
  assert.equal(ok.type, 'image/png');
  assert.equal(route(demo, 'GET', '/files?run=run-0042&test=checkout-card&path=checkout-card.json').status, 404, 'not named by the bundle');
  assert.equal(route(demo, 'GET', '/files?run=run-0042&test=checkout-card&path=../../runs/run-0042.json').status, 404);
  assert.equal(route(demo, 'GET', '/files?run=..&test=checkout-card&path=x').status, 404);

  // A bundle that names a path outside the workspace is refused too.
  const root = tmp('escape');
  seedDemo(root);
  const outside = join(tmpdir(), `kaas-dash-secret-${process.pid}.txt`);
  writeFileSync(outside, 'secret');
  const file = join(root, '.kaas-qa', 'evidence', 'run-0040', 'login-email.json');
  const bundle = JSON.parse(readFileSync(file, 'utf8'));
  bundle.steps[0].screenshot_path = `../../../../${outside.split('/').slice(-1)[0]}`;
  writeFileSync(file, JSON.stringify(bundle));
  const store = createStore(root);
  assert.equal(route(store, 'GET', `/files?run=run-0040&test=login-email&path=${encodeURIComponent(bundle.steps[0].screenshot_path)}`).status, 404);
});

test('values are escaped, so a hostile issue title renders as text', () => {
  const root = tmp('xss');
  mkdirSync(join(root, '.kaas-qa'), { recursive: true });
  writeFileSync(
    join(root, '.kaas-qa', 'issues.json'),
    JSON.stringify([{ id: 'issue-1', title: '<img src=x onerror=alert(1)>', status: 'open', summary: '"><b>', comments: [], created_at: '2026-11-26T09:00:00Z' }]),
  );
  const store = createStore(root);
  for (const url of ['/issues', '/issues/issue-1', '/']) {
    const body = get(store, url).body;
    assert.doesNotMatch(body, /<img src=x/);
    assert.match(body, /&lt;img src=x onerror=alert\(1\)&gt;/);
  }
});

test('an error shows plain words to the viewer and the detail only in the operator log', async () => {
  const broken = { ...demo, runs: () => { throw new Error('ENOENT /srv/internal-host-7/runs at Object.<anonymous>'); } } as Store;
  const logged: string[] = [];
  const h = handler(broken, (l) => logged.push(l));
  let status = 0;
  let body = '';
  const headers: Record<string, string> = {};
  const res = {
    writeHead(s: number, hs: Record<string, string>) {
      status = s;
      Object.assign(headers, hs);
    },
    end(b?: string | Buffer) {
      body = String(b ?? '');
    },
  };
  h({ method: 'GET', url: '/runs' } as never, res as never);
  assert.equal(status, 500);
  assert.doesNotMatch(body, /internal-host|ENOENT|Object\.<anonymous>|at /);
  assert.match(body, /Something went wrong/);
  assert.match(logged.join('\n'), /internal-host-7/);
  assert.match(headers['content-security-policy'] ?? '', /default-src 'none'/);
});

test('the dashboard is read only and unknown paths are 404', () => {
  assert.equal(route(demo, 'POST', '/issues').status, 405);
  assert.equal(route(demo, 'GET', '/no-such-page').status, 404);
  assert.equal(route(demo, 'GET', '/runs/%E0%A4%A').status, 404, 'a malformed escape is a 404, not a crash');
  assert.equal(route(demo, 'GET', '/_ui/../../package.json').status, 404);
  assert.equal(route(demo, 'GET', '/_ui/ui.css').status, 200);
  assert.equal(route(demo, 'GET', '/_ui/dashboard.css').status, 200);
});

test('two stores in one process read their own workspace', () => {
  const other = createStore(tmp('other'));
  assert.equal(other.runs().length, 0);
  assert.equal(demo.runs().length, 5, 'the demo store still reads the demo after another store was made');
  assert.equal(other.runs().length, 0);
});

test('changes tested counts pass and fail verdicts, not unverified or skipped', () => {
  const v = (verdict: VerdictV1['verdict']) => ({ verdict }) as VerdictV1;
  assert.deepEqual(changesTested([]), { tested: 0, total: 0, percent: null });
  assert.deepEqual(changesTested([v('pass'), v('fail'), v('unverified'), v('skipped')]), { tested: 2, total: 4, percent: 50 });
  assert.match(get(demo, '/coverage').body, /4 of 7 pull requests had a pass or fail verdict/);
});

test('coverage gap todos come from the coverage risk ranking', () => {
  const body = get(demo, '/coverage').body;
  assert.match(body, /Write a test<\/span> for Returns/);
  assert.match(body, /Write a test<\/span> for Wishlist/);
  assert.match(body, /Review the tests<\/span> for Checkout/);
});

test('cases summarise the latest result per test and mark quarantined tests from the flaky ledger', () => {
  const run = (id: string, at: string, status: RunV1['cases'][number]['status']): RunV1 => ({
    schema: 'run.v1', id, trigger: 'manual', target_url: 'http://x', commit: 'a', cache_mode: 'replay', started_at: at, ended_at: at,
    cases: [{ test_id: 't1', status }],
  });
  const rows = summarizeCases([], [run('r2', '2026-11-26T10:00:00Z', 'failed'), run('r1', '2026-11-26T09:00:00Z', 'passed')], (id) => id === 't1');
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.last_status, 'failed');
  assert.equal(rows[0]?.passed, 1);
  assert.equal(rows[0]?.runs, 2);
  assert.equal(rows[0]?.flaky, true);
  assert.match(get(demo, '/cases').body, /search-products[\s\S]*?Quarantined/);
});

// Copied from KaaS-team/factory@34312ec903a07e5fcdefc4c2df5d387026d30b1d ee/contract/testdata/conformance.json (audit).
const CONFORMANCE: { events: Omit<AuditEvent, 'seq' | 'prev_hash' | 'hash'>[]; want: { canonical: string; hash: string }[] } = {
  events: [
    { time: '2026-11-26T09:00:00.000Z', actor: 'u-alice', action: 'policy.edit', resource: 'acme', outcome: 'allow', reason: 'authz.granted', data: { layer: 'org' } },
    { time: '2026-11-26T09:05:30.250Z', actor: 'bot-claude-1', action: 'run.start', resource: 'acme/factory', outcome: 'deny', reason: 'budget.exceeded', data: { key: 'bot/bot-claude-1', note: 'caf\u00e9 <limit> & "quota"\n\u2028\u0001' } },
    { time: '2026-11-26T09:06:00.999Z', actor: 'u-bob', action: 'merge', resource: 'acme/factory', outcome: 'allow', reason: '', data: {} },
  ],
  want: [
    { canonical: '{"action":"policy.edit","actor":"u-alice","data":{"layer":"org"},"outcome":"allow","reason":"authz.granted","resource":"acme","seq":1,"time":"2026-11-26T09:00:00.000Z"}', hash: 'caf15460589ab0e7cdab5605a711be39cf30f8e4d0178b963be13ac55fbdd894' },
    { canonical: '{"action":"run.start","actor":"bot-claude-1","data":{"key":"bot/bot-claude-1","note":"caf\u00e9 <limit> & \\"quota\\"\\n\u2028\\u0001"},"outcome":"deny","reason":"budget.exceeded","resource":"acme/factory","seq":2,"time":"2026-11-26T09:05:30.250Z"}', hash: '0509c58e81211f0bb534a03607cf46b702071721fc7bf62174f116d4725d1c77' },
    { canonical: '{"action":"merge","actor":"u-bob","data":{},"outcome":"allow","reason":"","resource":"acme/factory","seq":3,"time":"2026-11-26T09:06:00.999Z"}', hash: '4c6c4c04c6e89171312e3007260399c5004d0e692fc90fffd03a5d286c975de3' },
  ],
};

test('the audit adapter matches the ee contract canonical form and hash chain, and finds a tampered event', () => {
  let prev = '';
  const chain: AuditEvent[] = CONFORMANCE.events.map((e, i) => {
    const event: AuditEvent = { ...e, seq: i + 1, prev_hash: prev || '0'.repeat(64), hash: '' };
    assert.equal(canonical(event), CONFORMANCE.want[i]?.canonical);
    event.hash = chainHash(prev, event);
    assert.equal(event.hash, CONFORMANCE.want[i]?.hash);
    prev = event.hash;
    return event;
  });
  assert.equal(verifyChain(chain), null);
  const tampered = chain.map((e) => ({ ...e }));
  (tampered[1] as AuditEvent).actor = 'mallory';
  assert.equal(verifyChain(tampered), 2);
  assert.equal(verifyChain(readAudit(demoRoot)), null);
  assert.match(get(demo, '/admin/audit').body, /Chain intact/);
});

test('dashboard CSS uses only ui tokens that exist, and the vendored ui CSS names its source', () => {
  const dir = new URL('../src/dashboard/', import.meta.url);
  const tokens = readFileSync(new URL('vendor/ui/tokens.css', dir), 'utf8');
  const defined = new Set([...tokens.matchAll(/(--ui-[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
  const own = readFileSync(new URL('dashboard.css', dir), 'utf8');
  assert.doesNotMatch(own.replace(/\/\*[\s\S]*?\*\//g, ''), /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, 'no raw colours');
  assert.doesNotMatch(own, /font-family/, 'no new font stacks');
  for (const m of own.matchAll(/var\((--[a-z0-9-]+)\)/g)) assert.ok(defined.has(m[1] as string), `${m[1]} is not a ui token`);
  for (const f of readdirSync(new URL('vendor/ui/', dir))) {
    assert.match(readFileSync(new URL(`vendor/ui/${f}`, dir), 'utf8'), /^\/\* Ported from KaaS-team\/ui@[0-9a-f]{40} css\//, f);
  }
});

test('kaas-qa dashboard serves pages over HTTP and checks its flags', async () => {
  const out: string[] = [];
  const ctx = (argv: string[]) => ({ argv, cwd: demoRoot, out: (l: string) => out.push(l), err: (l: string) => out.push(l) });
  assert.equal(await dashboardCommand.run(ctx(['--help'])), 0);
  assert.match(out.join('\n'), /Usage: kaas-qa dashboard/);
  assert.equal(await dashboardCommand.run(ctx(['--port', 'abc'])), 1);
  assert.equal(await dashboardCommand.run(ctx(['--nope'])), 1);

  const server = await startDashboard({ root: demoRoot, port: 0, log: () => {} });
  try {
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const res = await fetch(`http://127.0.0.1:${port}/runs/run-0042`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-security-policy') ?? '', /script-src|default-src 'none'/);
    assert.match(await res.text(), /What broke <span class="ui-muted ui-num">1 of 4<\/span>/);
    const css = await fetch(`http://127.0.0.1:${port}/_ui/tokens.css`);
    assert.match(css.headers.get('content-type') ?? '', /text\/css/);
  } finally {
    server.close();
  }
});
