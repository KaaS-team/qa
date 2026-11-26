/** The structural test: every dashboard and MCP route needs an authenticated principal, and the authorizer decides the rest. */
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createStore, handler, seedDemo } from '../src/dashboard/index.ts';
import { AuditLog } from '../src/ee/audit.ts';
import { can } from '../src/ee/authz.ts';
import { Budget, microsOf } from '../src/ee/budget.ts';
import { ROLES, type Principal, type Role } from '../src/ee/contract.ts';
import { EeGuard, GuardDenied, SESSION_COOKIE, sha256Hex } from '../src/ee/guard.ts';
import { IdentityStore } from '../src/ee/identity.ts';
import { OtlpExporter, toOtlp } from '../src/ee/otlp.ts';
import { DASHBOARD_ROUTES, SPEND_TOOLS, actionForTool, needFor } from '../src/ee/routes.ts';
import { scimHandler } from '../src/ee/scim.ts';
import { OidcClient } from '../src/ee/sso/oidc.ts';
import { loadTools } from '../src/mcp/registry.ts';
import { serveHttp } from '../src/mcp/server.ts';
import { setWorkspace } from '../src/mcp/workspace.ts';

const closers: (() => void)[] = [];
after(() => closers.forEach((c) => c()));

const groupMap = Object.fromEntries(ROLES.filter((r) => r !== 'bot').map((r) => [`${r}s`, { roles: [{ role: r, scope: { kind: 'org' as const, id: 'acme' } }] }]));
const SCIM_TOKEN = 'provisioning-token';

function world(opts: { budget?: Budget; oidc?: OidcClient } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'kaas-routes-'));
  seedDemo(root);
  setWorkspace(root);
  const identity = new IdentityStore({ org: 'acme', groupMap, dir: join(root, '.kaas-qa', 'ee'), verifyOidc: opts.oidc ? (t) => opts.oidc!.verifyIdToken(t) : undefined });
  const audit = new AuditLog({ path: join(root, '.kaas-qa', 'ee', 'audit.jsonl') });
  const tokens: Partial<Record<Role, string>> = {};
  for (const r of ROLES) {
    if (r === 'bot') {
      identity.registerPrincipal({ id: 'bot-1', kind: 'bot', roles: [{ role: 'bot', scope: { kind: 'org', id: 'acme' } }] });
      tokens.bot = identity.issueToken('bot-1', 'agent_token');
      continue;
    }
    const u = identity.createUser({ userName: `${r}@acme.test`, externalId: `idp-${r}` });
    identity.createGroup({ displayName: `${r}s`, members: [u.scimId] });
    tokens[r] = identity.issueToken(u.principalId);
  }
  const guard = new EeGuard({ identity, audit, budget: opts.budget, runReserveUsd: 0.01, oidc: opts.oidc, scim: scimHandler({ identity, audit, tokenSha256: sha256Hex(SCIM_TOKEN) }) });
  const log: string[] = [];
  const dash: Server = createServer(handler(createStore(root), (l) => log.push(l), { startRun: async () => ({ id: 'run-x' }) }, [], guard));
  return { root, identity, audit, guard, tokens, dash, log };
}

async function listen(s: Server): Promise<string> {
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  closers.push(() => s.close());
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}

const auth = (t?: string): Record<string, string> => (t ? { authorization: `Bearer ${t}` } : {});

test('dashboard: every route without a credential is refused, for every method', async () => {
  const w = world();
  const base = await listen(w.dash);
  const publicRoutes = DASHBOARD_ROUTES.filter((r) => r.need === 'public');
  assert.deepEqual(publicRoutes.map((r) => r.example), ['/auth/login', '/auth/callback', '/auth/saml/acs']);
  for (const r of DASHBOARD_ROUTES) {
    for (const method of [r.method, 'GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      const res = await fetch(base + r.example, { method, redirect: 'manual', headers: { cookie: `${SESSION_COOKIE}=forged` } });
      if (r.need === 'public' && method === r.method) {
        // Sign-in routes serve nothing but a redirect or an error, and with no SSO set up say so.
        assert.ok([302, 401, 404].includes(res.status), `${method} ${r.example} -> ${res.status}`);
        assert.ok(!(await res.text()).includes('<html'), `${method} ${r.example} served a page`);
      } else {
        assert.equal(res.status, 401, `${method} ${r.example}`);
      }
    }
  }
  for (const path of ['/zzz', '/admin', '/admin/anything', '/api/anything', '/../etc/passwd', '/runs/%00', '/_ui/../../package.json']) {
    assert.equal((await fetch(base + path, { redirect: 'manual' })).status, 401, path);
  }
  // A deprovisioned principal's token is refused like no token.
  const gone = w.identity.principal('bot-1') as Principal;
  w.identity.deprovision(gone.id);
  assert.equal((await fetch(`${base}/`, { headers: auth(w.tokens.bot) })).status, 401);
  assert.equal((await fetch(`${base}/`, { headers: auth('kqa_not-a-token') })).status, 401);
  assert.ok(w.audit.search({ action: 'auth.required' }).length > 20);
  w.audit.verify();
});

test('dashboard: every link in the nav is in the route table, and roles decide what each page answers', async () => {
  const w = world();
  const base = await listen(w.dash);
  const home = await (await fetch(`${base}/`, { headers: auth(w.tokens.owner) })).text();
  const hrefs = [...home.matchAll(/href="(\/[^"#]*)"/g)].map((m) => (m[1] as string).split('?')[0] as string).filter((h) => !h.startsWith('/_ui'));
  assert.ok(hrefs.includes('/runs') && hrefs.includes('/admin/audit'));
  for (const h of new Set(hrefs)) assert.ok(DASHBOARD_ROUTES.some((r) => r.method === 'GET' && r.pattern.test(h)), `${h} is not in the route table`);

  const status = async (role: Role, path: string, method = 'GET') => (await fetch(base + path, { method, headers: auth(w.tokens[role]), redirect: 'manual' })).status;
  const denied = async (role: Role, path: string, method = 'GET') => {
    const res = await fetch(base + path, { method, headers: auth(w.tokens[role]), redirect: 'manual' });
    return res.status === 403 && (await res.text()).startsWith('You do not have permission');
  };
  for (const r of DASHBOARD_ROUTES.filter((x) => x.method === 'GET' && x.need !== 'public' && x.need !== 'authenticated' && x.need !== 'scim')) {
    for (const role of ROLES) {
      const want = can(w.identity.principal(role === 'bot' ? 'bot-1' : (w.identity.listUsers().find((u) => u.userName.startsWith(role))?.principalId as string)) as Principal, r.need as never, { org: 'acme' }).allow;
      assert.equal(await denied(role, r.example), !want, `${role} ${r.example} (${r.need})`);
    }
  }
  assert.equal(await status('owner', '/admin/users'), 200);
  assert.equal(await denied('admin', '/admin/users'), true);
  assert.equal(await denied('viewer', '/admin/audit'), true);
  assert.equal(await status('viewer', '/runs'), 200);
  // Writes need run.start: a viewer is refused, a member passes the guard (the page may still say no).
  assert.equal(await denied('viewer', '/cases/new', 'POST'), true);
  assert.equal(await denied('member', '/cases/t1/run', 'POST'), false);
  // The audit log holds each refusal with the reason and verifies.
  const denies = w.audit.search({ outcome: 'deny', actor: w.identity.listUsers().find((u) => u.userName.startsWith('viewer'))?.principalId });
  assert.ok(denies.some((e) => e.action === 'admin.users' && e.reason === 'authz.role_lacks_action'));
  w.audit.verify();
});

test('dashboard: SCIM answers behind its own token, and the audit export is gated by audit.export', async () => {
  const w = world();
  const base = await listen(w.dash);
  assert.equal((await fetch(`${base}/scim/v2/Users`, { headers: auth(w.tokens.owner) })).status, 401, 'a principal token is not the SCIM token');
  const ok = await fetch(`${base}/scim/v2/Users`, { headers: auth(SCIM_TOKEN) });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).totalResults, 4);
  assert.equal((await fetch(`${base}/admin/audit/export`, { headers: auth(w.tokens.member) })).status, 403);
  const exp = await fetch(`${base}/admin/audit/export`, { headers: auth(w.tokens.admin) });
  assert.equal(exp.status, 200);
  assert.ok((await exp.json()).resourceLogs[0].scopeLogs[0].logRecords.length > 0);
});

// OIDC sign-in through the dashboard, with a fake IdP.
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
function fakeIdp() {
  const ISS = 'https://idp.example';
  const codes = new Map<string, { challenge: string; nonce: string; sub: string }>();
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { 'content-type': 'application/json' } });
    if (u.endsWith('/.well-known/openid-configuration')) return json({ issuer: ISS, authorization_endpoint: `${ISS}/authorize`, token_endpoint: `${ISS}/token`, jwks_uri: `${ISS}/jwks` });
    if (u.endsWith('/jwks')) return json({ keys: [{ ...rsa.publicKey.export({ format: 'jwk' }), kid: 'k', use: 'sig', alg: 'RS256' }] });
    const form = new URLSearchParams(String(init?.body));
    const c = codes.get(form.get('code') ?? '');
    if (!c || createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') !== c.challenge) return new Response('{}', { status: 400 });
    const b = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');
    const data = `${b({ alg: 'RS256', kid: 'k' })}.${b({ iss: ISS, aud: 'cid', sub: c.sub, exp: Math.floor(Date.now() / 1000) + 600, iat: Math.floor(Date.now() / 1000), nonce: c.nonce })}`;
    return json({ id_token: `${data}.${sign('sha256', Buffer.from(data), rsa.privateKey).toString('base64url')}` });
  }) as typeof fetch;
  return { codes, oidc: new OidcClient({ issuer: ISS, clientId: 'cid', redirectUri: 'https://qa.example/auth/callback', fetch: f }) };
}

test('dashboard: OIDC sign-in sets a session, a stranger and a bad state are refused, deprovisioning ends the session', async () => {
  const idp = fakeIdp();
  const w = world({ oidc: idp.oidc });
  const base = await listen(w.dash);
  const start = async (sub: string) => {
    const r = await fetch(`${base}/auth/login`, { redirect: 'manual' });
    assert.equal(r.status, 302);
    const u = new URL(r.headers.get('location') as string);
    idp.codes.set(`code-${sub}`, { challenge: u.searchParams.get('code_challenge') as string, nonce: u.searchParams.get('nonce') as string, sub });
    return u.searchParams.get('state') as string;
  };
  const stranger = await start('idp-nobody');
  assert.equal((await fetch(`${base}/auth/callback?code=code-idp-nobody&state=${stranger}`, { redirect: 'manual' })).status, 401);
  assert.equal((await fetch(`${base}/auth/callback?code=code-idp-nobody&state=wrong`, { redirect: 'manual' })).status, 401);

  const state = await start('idp-viewer');
  const cb = await fetch(`${base}/auth/callback?code=code-idp-viewer&state=${state}`, { redirect: 'manual' });
  assert.equal(cb.status, 302);
  const set = cb.headers.get('set-cookie') as string;
  assert.match(set, /HttpOnly/);
  assert.match(set, /SameSite=Lax/);
  const cookie = set.split(';')[0] as string;
  assert.equal((await fetch(`${base}/runs`, { headers: { cookie } })).status, 200);
  // The state is single use.
  assert.equal((await fetch(`${base}/auth/callback?code=code-idp-viewer&state=${state}`, { redirect: 'manual' })).status, 401);
  const viewer = w.identity.listUsers().find((u) => u.userName.startsWith('viewer'));
  w.identity.deprovision(viewer?.principalId as string);
  assert.equal((await fetch(`${base}/runs`, { headers: { cookie } })).status, 401);
  assert.ok(w.audit.search({ action: 'auth.login', outcome: 'allow' }).length === 1);
  assert.ok(w.audit.search({ action: 'auth.login', outcome: 'deny' }).length >= 2);
  // Logout revokes the session for a still-active user.
  const state2 = await start('idp-member');
  const cb2 = await fetch(`${base}/auth/callback?code=code-idp-member&state=${state2}`, { redirect: 'manual' });
  const c2 = (cb2.headers.get('set-cookie') as string).split(';')[0] as string;
  assert.equal((await fetch(`${base}/auth/logout`, { method: 'POST', headers: { cookie: c2 } })).status, 204);
  assert.equal((await fetch(`${base}/runs`, { headers: { cookie: c2 } })).status, 401);
});

test('mcp http: every path needs a principal; tools follow the authorizer; the OAuth routes are off', async () => {
  const w = world();
  const { server, url } = await serveHttp({ port: 0, guard: w.guard, log: () => {} });
  closers.push(() => server.close());
  const rpc = (token: string | undefined, body: unknown) => fetch(`${url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', ...auth(token) }, body: JSON.stringify(body) });

  const tools = await loadTools();
  assert.ok(tools.length > 20);
  // Walk every route the server could answer, every method, with no credential and a bad one.
  const paths = ['/mcp', '/', '/register', '/authorize', '/token', '/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource', '/anything'];
  for (const p of paths) {
    for (const method of ['GET', 'POST', 'PUT', 'DELETE']) {
      for (const headers of [{}, auth('kqa_bad')]) {
        const res = await fetch(url + p, { method, headers, body: method === 'POST' ? '{}' : undefined });
        assert.equal(res.status, 401, `${method} ${p}`);
      }
    }
  }
  assert.ok(w.audit.search({ action: 'auth.required' }).length >= paths.length * 8);

  // tools/list matches the authorizer for every role, for every tool.
  for (const role of ROLES) {
    const p = w.identity.principal(role === 'bot' ? 'bot-1' : (w.identity.listUsers().find((u) => u.userName.startsWith(role))?.principalId as string)) as Principal;
    const list = (await (await rpc(w.tokens[role], { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json()).result.tools.map((t: { name: string }) => t.name).sort();
    const want = tools.filter((t) => can(p, actionForTool(t), { org: 'acme' }).allow).map((t) => t.name).sort();
    assert.deepEqual(list, want, role);
  }
  // A viewer calling a write tool is refused and the refusal is audited with its reason.
  const call = async (role: Role, name: string, args: object = {}) => (await (await rpc(w.tokens[role], { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } })).json()).result;
  const refused = await call('viewer', 'runs-cancel', { id: 'r1' });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /not permitted.*authz.role_lacks_action/);
  assert.ok(w.audit.search({ action: 'run.cancel', outcome: 'deny' }).length >= 1);
  const ok = await call('viewer', 'runs-list');
  assert.equal(ok.isError, false);
  w.audit.verify();
});

test('every MCP tool maps to a real action, and spend tools are write tools', async () => {
  const tools = await loadTools();
  for (const t of tools) {
    const a = actionForTool(t);
    assert.ok(a, t.name);
    if (t.scope === 'read') assert.equal(a, 'run.read', t.name);
  }
  for (const n of SPEND_TOOLS) {
    const t = tools.find((x) => x.name === n);
    if (t) assert.notEqual(t.scope, 'read', n);
  }
  assert.equal(needFor(DASHBOARD_ROUTES, 'GET', '/never-listed'), 'settings.write');
  assert.equal(needFor(DASHBOARD_ROUTES, 'HEAD', '/runs'), 'run.read');
});

test('budget: a run is refused once the cap is spent, over MCP and the dashboard, and a failed run frees its hold', async () => {
  const budget = new Budget([{ key: { scope: 'org', id: 'acme' }, micros: microsOf(0.03) }]);
  const w = world({ budget });
  const { server, url } = await serveHttp({ port: 0, guard: w.guard, log: () => {} });
  closers.push(() => server.close());
  const base = await listen(w.dash);
  const member = w.identity.principal(w.identity.listUsers().find((u) => u.userName.startsWith('member'))?.principalId as string) as Principal;
  const sg = w.guard.sessionGuard(member);
  const tool = { name: 'runs-start', scope: 'write' as const };
  let ran = 0;
  const work = async (cost?: number) => (ran++, { id: 'r', ...(cost === undefined ? {} : { cost_usd: cost }) });

  // A failed run releases its hold, so it spends nothing.
  await assert.rejects(sg.call(tool, async () => { throw new Error('boom'); }), /boom/);
  assert.equal(budget.remaining({ scope: 'org', id: 'acme' }).remaining, microsOf(0.03));
  // Two runs at the default hold, then actual cost is committed, which can pass the cap.
  await sg.call(tool, () => work());
  await sg.call(tool, () => work(0.02));
  assert.equal(budget.remaining({ scope: 'org', id: 'acme' }).remaining, 0);
  await assert.rejects(sg.call(tool, () => work()), (e: unknown) => e instanceof GuardDenied && e.reason === 'budget.exceeded' && /budget is spent \(org\/acme\)/.test(e.message));
  assert.equal(ran, 2, 'the refused run never started');
  // Reads are not spend: a spent budget does not block them.
  assert.equal((await sg.call({ name: 'runs-list', scope: 'read' }, async () => 'ok')), 'ok');

  const res = await (await fetch(`${url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', ...auth(w.tokens.member) }, body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'runs-start', arguments: { url: 'http://localhost:1', tests: ['x'] } } }) })).json();
  assert.equal(res.result.isError, true);
  assert.match(res.result.content[0].text, /budget is spent/);
  const post = await fetch(`${base}/cases/t1/run`, { method: 'POST', headers: { ...auth(w.tokens.member), 'content-type': 'application/x-www-form-urlencoded', origin: base }, body: 'url=http%3A%2F%2Flocalhost' });
  assert.equal(post.status, 402);
  assert.ok(w.audit.search({ outcome: 'deny' }).filter((e) => e.reason === 'budget.exceeded').length >= 3);
  w.audit.verify();
});

test('otlp: records carry the event and hash, the cursor moves only on success', async () => {
  const log = new AuditLog();
  log.record({ actor: 'u1', action: 'run.start', resource: 'acme', outcome: 'allow', data: { tool: 'runs-start' }, time: '2026-11-26T09:00:00.250Z' });
  log.record({ actor: 'u2', action: 'merge', resource: 'acme/app', outcome: 'deny', reason: 'authz.no_binding' });
  const body = toOtlp(log.all()) as any;
  const rec = body.resourceLogs[0].scopeLogs[0].logRecords[0];
  assert.equal(rec.timeUnixNano, String(Date.parse('2026-11-26T09:00:00.250Z') * 1_000_000));
  assert.equal(rec.severityText, 'INFO');
  assert.equal(body.resourceLogs[0].scopeLogs[0].logRecords[1].severityText, 'WARN');
  const attrs = Object.fromEntries(rec.attributes.map((a: any) => [a.key, a.value.stringValue ?? a.value.intValue]));
  assert.deepEqual({ seq: attrs['kaas.audit.seq'], hash: attrs['kaas.audit.hash'], tool: attrs['kaas.audit.data.tool'] }, { seq: '1', hash: log.all()[0]?.hash, tool: 'runs-start' });

  const sent: { url: string; headers: Record<string, string>; body: any }[] = [];
  let fail = true;
  const f = (async (url: string, init: RequestInit) => {
    if (fail) return new Response('no', { status: 503 });
    sent.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
    return new Response('{}', { status: 200 });
  }) as unknown as typeof fetch;
  const ex = new OtlpExporter({ endpoint: 'https://collector.example:4318/', headers: { 'x-token': 't' }, fetch: f });
  await assert.rejects(ex.flush(log.all()), /HTTP 503/);
  assert.equal(ex.lastSeq, 0);
  fail = false;
  assert.equal(await ex.flush(log.all()), 2);
  assert.equal(sent[0]?.url, 'https://collector.example:4318/v1/logs');
  assert.equal(sent[0]?.headers['content-type'], 'application/json');
  assert.equal(sent[0]?.headers['x-token'], 't');
  log.record({ actor: 'u3', action: 'run.read', resource: 'acme', outcome: 'error' });
  assert.equal(await ex.flush(log.all()), 1);
  assert.equal(await ex.flush(log.all()), 0);
});
