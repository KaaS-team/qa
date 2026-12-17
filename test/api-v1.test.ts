// JSON API v1: every route file names a scope, the routes answer from the demo workspace, and with
// enterprise controls on an unauthenticated call is refused and the scope decides who may read.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { apiRules, loadRoutes, routeApi } from '../src/dashboard/api/index.ts';
import { createStore, handler, seedDemo } from '../src/dashboard/index.ts';
import { AuditLog } from '../src/ee/audit.ts';
import { ROLES, type Role } from '../src/ee/contract.ts';
import { EeGuard } from '../src/ee/guard.ts';
import { IdentityStore } from '../src/ee/identity.ts';
import { setWorkspace } from '../src/mcp/workspace.ts';

const closers: (() => void)[] = [];
after(() => closers.forEach((c) => c()));

const root = mkdtempSync(join(tmpdir(), 'kaas-api-'));
seedDemo(root);
setWorkspace(root);
const store = createStore(root);

test('every route file default-exports a GET route with a path under /api/v1 and a scope', async () => {
  const files = readdirSync(new URL('../src/dashboard/api/routes/', import.meta.url)).filter((f) => f.endsWith('.ts'));
  const routes = await loadRoutes();
  assert.equal(routes.length, files.length, 'every file loads as one route');
  for (const r of routes) {
    assert.equal(r.method, 'GET');
    assert.match(r.path, /^\/api\/v1\/[a-z]/);
    assert.ok(r.scope === 'run.read' || r.scope === 'settings.write', `${r.path} has a scope`);
    assert.equal(typeof r.handler, 'function');
  }
  const paths = routes.map((r) => r.path);
  for (const p of ['runs', 'runs/:id', 'cases', 'findings', 'issues', 'coverage', 'knowledge', 'schedules', 'settings']) assert.ok(paths.includes(`/api/v1/${p}`), p);
  assert.equal(new Set(paths).size, paths.length, 'no duplicate paths');
});

test('routes answer JSON from the demo workspace', async () => {
  const runs = (await routeApi(store, 'GET', '/api/v1/runs')).body as { runs: { id: string }[] };
  assert.ok(runs.runs.length > 0);
  const id = runs.runs[0]!.id;
  const detail = await routeApi(store, 'GET', `/api/v1/runs/${id}`);
  assert.equal(detail.status, 200);
  assert.equal((detail.body as { run: { id: string } }).run.id, id);
  assert.equal((await routeApi(store, 'GET', '/api/v1/runs/nope')).status, 404);
  for (const p of ['cases', 'findings', 'issues', 'coverage', 'knowledge', 'schedules', 'settings']) {
    assert.equal((await routeApi(store, 'GET', `/api/v1/${p}`)).status, 200, p);
  }
  assert.equal((await routeApi(store, 'GET', '/api/v1/nothing')).status, 404);
  assert.equal((await routeApi(store, 'POST', '/api/v1/runs')).status, 405);
});

async function world() {
  const ee = mkdtempSync(join(tmpdir(), 'kaas-api-ee-'));
  const groupMap = Object.fromEntries(ROLES.filter((r) => r !== 'bot').map((r) => [`${r}s`, { roles: [{ role: r, scope: { kind: 'org' as const, id: 'acme' } }] }]));
  const identity = new IdentityStore({ org: 'acme', groupMap, dir: join(ee, 'id') });
  const audit = new AuditLog({ path: join(ee, 'audit.jsonl') });
  const tokens: Partial<Record<Role, string>> = {};
  for (const r of ROLES.filter((x) => x !== 'bot')) {
    const u = identity.createUser({ userName: `${r}@acme.test`, externalId: `idp-${r}` });
    identity.createGroup({ displayName: `${r}s`, members: [u.scimId] });
    tokens[r] = identity.issueToken(u.principalId);
  }
  const guard = new EeGuard({ identity, audit });
  const s: Server = createServer(handler(store, () => {}, undefined, [], guard));
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  closers.push(() => s.close());
  return { base: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, tokens, audit };
}

test('with enterprise controls on, an unauthenticated call is refused on every route', async () => {
  const w = await world();
  for (const r of await loadRoutes()) {
    const res = await fetch(w.base + r.path.replace(/:[a-z]+/g, 'x'), { headers: { cookie: 'kaas_qa_session=forged' } });
    assert.equal(res.status, 401, r.path);
    assert.doesNotMatch(await res.text(), /"runs"|"setup"|"knowledge"/);
  }
  assert.equal((await fetch(`${w.base}/api/v1/unknown`)).status, 401);
  assert.equal((await fetch(`${w.base}/api/v1/runs`, { method: 'POST' })).status, 401);
});

test('with enterprise controls on, the route scope decides who may read', async () => {
  const w = await world();
  const as = (role: Role, path: string) => fetch(w.base + path, { headers: { authorization: `Bearer ${w.tokens[role]}` } });
  assert.equal((await as('viewer', '/api/v1/runs')).status, 200);
  assert.equal((await as('viewer', '/api/v1/settings')).status, 403, 'settings needs settings.write');
  assert.equal((await as('admin', '/api/v1/settings')).status, 200);
  const rules = await apiRules();
  assert.equal(rules.find((r) => r.example === '/api/v1/settings')?.need, 'settings.write');
});
