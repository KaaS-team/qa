import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AuditLog } from '../src/ee/audit.ts';
import { can } from '../src/ee/authz.ts';
import { IdentityStore } from '../src/ee/identity.ts';
import { scimHandler } from '../src/ee/scim.ts';
import { sha256Hex } from '../src/ee/guard.ts';
import { readAudit, verifyChain, listPrincipals } from '../src/dashboard/ee.ts';

const TOKEN = 'scim-secret-token';
const PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const GROUPS = {
  'qa-admins': { roles: [{ role: 'admin' as const, scope: { kind: 'org' as const, id: 'acme' } }] },
  'payments-devs': { roles: [{ role: 'member' as const, scope: { kind: 'team' as const, id: 'payments' } }], teams: ['payments'] },
};

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'kaas-scim-'));
  const dir = join(root, '.kaas-qa', 'ee');
  const audit = new AuditLog({ path: join(dir, 'audit.jsonl') });
  const identity = new IdentityStore({ org: 'acme', groupMap: GROUPS, dir });
  const handle = scimHandler({ identity, audit, tokenSha256: sha256Hex(TOKEN) });
  const server: Server = createServer((req, res) => void handle(req, res).then((done) => done || res.writeHead(404).end()));
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/scim/v2`;
  const call = async (method: string, path: string, body?: unknown, token: string | null = TOKEN) => {
    const res = await fetch(base + path, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/scim+json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, body: text ? (JSON.parse(text) as Record<string, any>) : {} };
  };
  return { root, dir, audit, identity, call, close: () => server.close() };
}

test('scim: no token and a wrong token are 401', async () => {
  const s = await setup();
  try {
    assert.equal((await s.call('GET', '/Users', undefined, null)).status, 401);
    assert.equal((await s.call('GET', '/Users', undefined, 'nope')).status, 401);
    assert.equal(s.audit.search({ outcome: 'deny' }).length, 2);
  } finally {
    s.close();
  }
});

test('scim: provision, map groups to roles, deprovision', async () => {
  const s = await setup();
  try {
    const created = await s.call('POST', '/Users', { schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'], userName: 'alice@acme.test', externalId: 'idp-alice', displayName: 'Alice', emails: [{ value: 'alice@acme.test', primary: true }], active: true });
    assert.equal(created.status, 201);
    const uid = created.body['id'] as string;
    assert.equal((await s.call('POST', '/Users', { userName: 'ALICE@acme.test' })).status, 409);

    // No group yet: no roles, so nothing is allowed.
    const p0 = s.identity.lookupBySCIM(uid);
    assert.equal(p0.roles, undefined);
    assert.equal(can(p0, 'run.read', { org: 'acme' }).reason, 'authz.no_binding');

    const g = await s.call('POST', '/Groups', { displayName: 'qa-admins', members: [{ value: uid }] });
    assert.equal(g.status, 201);
    const p1 = s.identity.lookupBySCIM(uid);
    assert.deepEqual(p1.roles, [{ role: 'admin', scope: { kind: 'org', id: 'acme' } }]);
    assert.equal(can(p1, 'audit.export', { org: 'acme' }).allow, true);
    assert.equal(can(p1, 'admin.users', { org: 'acme' }).reason, 'authz.role_lacks_action');
    assert.equal((await s.call('GET', `/Users/${uid}`)).body['groups'][0].display, 'qa-admins');

    // A group with a team-scoped role adds the team; removing from the first group drops the admin role.
    const g2 = await s.call('POST', '/Groups', { displayName: 'payments-devs' });
    await s.call('PATCH', `/Groups/${g2.body['id']}`, { schemas: [PATCH], Operations: [{ op: 'add', path: 'members', value: [{ value: uid }] }] });
    await s.call('PATCH', `/Groups/${g.body['id']}`, { schemas: [PATCH], Operations: [{ op: 'remove', path: `members[value eq "${uid}"]` }] });
    const p2 = s.identity.lookupBySCIM(uid);
    assert.deepEqual(p2.teams, ['payments']);
    assert.deepEqual(p2.roles, [{ role: 'member', scope: { kind: 'team', id: 'payments' } }]);
    assert.equal(can(p2, 'run.start', { org: 'acme', team: 'payments' }).allow, true);
    assert.equal(can(p2, 'run.start', { org: 'acme' }).reason, 'authz.no_binding');

    // A token issued before deprovisioning stops working the moment the IdP deletes the user.
    const token = s.identity.issueToken(p2.id);
    assert.equal((await s.identity.authenticate({ kind: 'api_token', value: token })).id, p2.id);
    assert.equal((await s.call('DELETE', `/Users/${uid}`)).status, 204);
    await assert.rejects(s.identity.authenticate({ kind: 'api_token', value: token }), /identity.deprovisioned/);
    assert.equal(s.identity.lookupBySCIM(uid).disabled, true);
    assert.equal(can(s.identity.lookupBySCIM(uid), 'run.read', { org: 'acme', team: 'payments' }).reason, 'authz.deprovisioned');
    assert.equal((await s.call('GET', `/Users/${uid}`)).body['active'], false);
    // Idempotent, and it keeps the record and the history.
    s.identity.deprovision(p2.id);
    assert.equal((await s.call('PATCH', `/Users/${uid}`, { schemas: [PATCH], Operations: [{ op: 'replace', path: 'active', value: 'True' }] })).status, 409);
    await assert.rejects(s.identity.authenticate({ kind: 'api_token', value: token }), /identity.deprovisioned/);
    assert.throws(() => s.identity.lookupBySCIM('missing'), /identity.not_found/);
    assert.throws(() => s.identity.deprovision('missing'), /identity.not_found/);

    // The audit log recorded each write and the chain holds; the dashboard reads the same files.
    assert.deepEqual(s.audit.search({ action: 'admin.users' }).map((e) => e.data?.['op']).slice(0, 3), ['create_user', 'create_group', 'create_group']);
    s.audit.verify();
    const read = readAudit(s.root);
    assert.ok(read.length >= 5);
    assert.equal(verifyChain(read), null);
    const shown = listPrincipals(s.root);
    assert.equal(shown.length, 1);
    assert.equal(shown[0]?.name, 'Alice');
    assert.equal(shown[0]?.disabled, true);
  } finally {
    s.close();
  }
});

test('scim: active=false by PATCH (Okta and Azure shapes) deprovisions; filters, paging and errors', async () => {
  const s = await setup();
  try {
    const a = await s.call('POST', '/Users', { userName: 'a@acme.test' });
    const b = await s.call('POST', '/Users', { userName: 'b@acme.test', emails: [{ value: 'b@acme.test' }] });
    const list = await s.call('GET', '/Users?count=1');
    assert.equal(list.body['totalResults'], 2);
    assert.equal(list.body['itemsPerPage'], 1);
    assert.equal((await s.call('GET', '/Users?filter=' + encodeURIComponent('userName eq "B@acme.test"'))).body['Resources'].length, 1);
    assert.equal((await s.call('GET', '/Users?filter=' + encodeURIComponent('userName co "b"'))).status, 400);
    await s.call('PATCH', `/Users/${a.body['id']}`, { schemas: [PATCH], Operations: [{ op: 'replace', value: { active: false } }] });
    await s.call('PATCH', `/Users/${b.body['id']}`, { schemas: [PATCH], Operations: [{ op: 'Replace', path: 'active', value: 'False' }] });
    for (const u of [a, b]) assert.equal(s.identity.lookupBySCIM(u.body['id']).disabled, true);
    // The userName of a deprovisioned user can be provisioned again, as a new principal.
    const again = await s.call('POST', '/Users', { userName: 'a@acme.test' });
    assert.equal(again.status, 201);
    assert.notEqual(s.identity.lookupBySCIM(again.body['id']).id, s.identity.lookupBySCIM(a.body['id']).id);
    assert.equal((await s.call('GET', '/Users/nope')).status, 404);
    assert.equal((await s.call('POST', '/Users', { displayName: 'x' })).status, 400);
    assert.equal((await s.call('POST', '/Groups', { displayName: 'g', members: [{ value: 'nope' }] })).status, 400);
    assert.equal((await s.call('GET', '/ServiceProviderConfig')).body['patch'].supported, true);
  } finally {
    s.close();
  }
});

test('identity: only provisioned users sign in; oidc and saml resolve to the provisioned principal; state survives a restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kaas-id-'));
  const mk = () =>
    new IdentityStore({
      org: 'acme',
      groupMap: GROUPS,
      dir,
      verifyOidc: async (t) => {
        if (t === 'bad') throw new Error('nope');
        return { sub: t, email: undefined };
      },
      verifySaml: async (r) => ({ nameId: r, attributes: { email: [`${r}`] } }),
    });
  let id = mk();
  const u = id.createUser({ userName: 'carol@acme.test', externalId: 'idp-carol', emails: ['carol@acme.test'] });
  const g = id.createGroup({ displayName: 'qa-admins', members: [u.scimId] });
  assert.equal((await id.authenticate({ kind: 'oidc_id_token', value: 'idp-carol' })).id, u.principalId);
  assert.equal((await id.authenticate({ kind: 'saml_assertion', value: 'carol@acme.test' })).roles?.[0]?.role, 'admin');
  await assert.rejects(id.authenticate({ kind: 'oidc_id_token', value: 'stranger' }), /identity.unauthenticated/);
  await assert.rejects(id.authenticate({ kind: 'oidc_id_token', value: 'bad' }), /identity.unauthenticated/);
  await assert.rejects(id.authenticate({ kind: 'api_token', value: 'kqa_nothing' }), /identity.unauthenticated/);
  const bot = id.registerPrincipal({ id: 'bot-1', kind: 'bot', roles: [{ role: 'bot', scope: { kind: 'org', id: 'acme' } }] });
  const agent = id.issueToken(bot.id, 'agent_token', 1000);
  assert.equal((await id.authenticate({ kind: 'agent_token', value: agent })).id, 'bot-1');
  await assert.rejects(id.authenticate({ kind: 'api_token', value: agent }), /identity.unauthenticated/);

  id = mk();
  assert.equal(id.lookupBySCIM(u.scimId).roles?.[0]?.role, 'admin');
  assert.equal(id.getGroup(g.id)?.members.length, 1);
  id.deprovision(u.principalId);
  await assert.rejects(id.authenticate({ kind: 'oidc_id_token', value: 'idp-carol' }), /identity.deprovisioned/);
  await assert.rejects(id.authenticate({ kind: 'saml_assertion', value: 'carol@acme.test' }), /identity.deprovisioned/);
  const unsupported = new IdentityStore({ org: 'acme' });
  await assert.rejects(unsupported.authenticate({ kind: 'oidc_id_token', value: 'x' }), /identity.unsupported_credential/);
  assert.ok(JSON.parse(readFileSync(join(dir, 'principals.json'), 'utf8')).some((p: { id: string; disabled?: boolean }) => p.id === u.principalId && p.disabled));
});

test('identity: an org-scope role of another org in the group map is refused', () => {
  assert.throws(() => new IdentityStore({ org: 'acme', groupMap: { g: { roles: [{ role: 'owner', scope: { kind: 'org', id: 'other' } }] } } }), /another org/);
});
