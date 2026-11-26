import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadGuard, buildGuard, eeDir } from '../src/ee/config.ts';
import { sha256Hex } from '../src/ee/guard.ts';
import { microsOf } from '../src/ee/budget.ts';

const org = { version: 1, layer: 'org', name: 'acme', budgets: [{ scope: 'org', id: 'acme', usd: 0.02, period: 'month' }] };

test('no config file means no guard, so local use is unchanged', () => {
  assert.equal(loadGuard(mkdtempSync(join(tmpdir(), 'kaas-cfg-'))), undefined);
});

test('config builds the guard, caps from policy, and the spend survives a restart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kaas-cfg-'));
  mkdirSync(eeDir(root), { recursive: true });
  writeFileSync(join(eeDir(root), 'org.json'), JSON.stringify(org));
  writeFileSync(join(eeDir(root), 'config.json'), JSON.stringify({ org: 'acme', policy: ['org.json'], runReserveUsd: 0.01, scim: { tokenSha256: sha256Hex('t') }, groups: {} }));
  const guard = loadGuard(root) as NonNullable<ReturnType<typeof loadGuard>>;
  guard.identity.registerPrincipal({ id: 'svc', kind: 'service', roles: [{ role: 'member', scope: { kind: 'org', id: 'acme' } }] });
  const p = guard.identity.principal('svc')!;
  const sg = guard.sessionGuard(p);
  const tool = { name: 'runs-start', scope: 'write' as const };
  await sg.call(tool, async () => ({}));
  await sg.call(tool, async () => ({}));
  await assert.rejects(sg.call(tool, async () => ({})), /budget is spent/);
  assert.ok(existsSync(join(eeDir(root), 'budget.json')));

  // A new process reads the spend back and still refuses.
  const again = loadGuard(root)!;
  await assert.rejects(again.sessionGuard(again.identity.principal('svc')!).call(tool, async () => ({})), /budget is spent/);
  assert.equal(microsOf(0.02), 20000);
  assert.throws(() => buildGuard(root, { org: '' } as never));
});

test('a config with no org is refused', () => {
  const root = mkdtempSync(join(tmpdir(), 'kaas-cfg-'));
  mkdirSync(eeDir(root), { recursive: true });
  writeFileSync(join(eeDir(root), 'config.json'), '{}');
  assert.throws(() => loadGuard(root), /org is required/);
});
