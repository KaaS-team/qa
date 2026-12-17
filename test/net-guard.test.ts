// F01: one network guard for load, scan and fuzz, and scrubbed finding URLs.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runFuzz } from '../src/api/index.ts';
import { assertAllowedResolved, LOAD_DEFAULTS } from '../src/load/config.ts';
import { writeFindings, readFindings } from '../src/modes/index.ts';
import { assertSafeTarget, isPrivateAddress, NetRefused } from '../src/net/index.ts';
import { assertResolvedTarget } from '../src/security/target.ts';

const to = (...ips: string[]) => async () => ips;

function project(config: unknown) {
  const dir = mkdtempSync(join(tmpdir(), 'kaas-qa-net-'));
  const bin = join(dir, 'st');
  writeFileSync(bin, `#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = --report-dir ] && d="$2"; shift; done\necho '<testsuites/>' > "$d/junit.xml"\n`);
  chmodSync(bin, 0o755);
  const cwd = join(dir, 'p');
  mkdirSync(cwd);
  writeFileSync(join(cwd, 'openapi.json'), '{}');
  if (config) writeFileSync(join(cwd, 'kaas-qa.config.json'), JSON.stringify(config));
  return { cwd, env: { ...process.env, KAAS_QA_SCHEMATHESIS_BIN: bin } };
}

test('fuzz fails closed with no config and refuses an unlisted host', async () => {
  const none = project(undefined);
  await assert.rejects(runFuzz(none.cwd, { spec: 'openapi.json', baseUrl: 'http://api.test', env: none.env, resolver: to('93.184.216.34') }), /not allowlisted/);
  const some = project({ fuzz: { allowHosts: ['api.test'] } });
  await assert.rejects(runFuzz(some.cwd, { spec: 'openapi.json', baseUrl: 'http://other.test', env: some.env, resolver: to('93.184.216.34') }), /not allowlisted/);
  await assert.rejects(runFuzz(some.cwd, { spec: 'http://169.254.169.254/spec.json', baseUrl: 'http://api.test', env: some.env, resolver: to('93.184.216.34') }), /not allowlisted/);
});

test('fuzz works with no network for a listed host', async () => {
  const p = project({ fuzz: { allowHosts: ['api.test'] } });
  const r = await runFuzz(p.cwd, { spec: 'openapi.json', baseUrl: 'http://api.test', env: p.env, resolver: to('93.184.216.34') });
  assert.equal(r.findings.length, 0);
});

test('a listed name that resolves to loopback or metadata is refused; allowPrivate lets it through', async () => {
  for (const ip of ['127.0.0.1', '169.254.169.254', '10.0.0.5', '192.168.1.1', '172.16.0.1', '::1', 'fe80::1', 'fd00::1', '::ffff:169.254.169.254']) {
    await assert.rejects(assertSafeTarget('http://api.test', ['api.test'], to(ip)), NetRefused, ip);
  }
  await assert.rejects(assertSafeTarget('http://api.test', ['api.test'], to('93.184.216.34', '127.0.0.1')), /resolves to 127\.0\.0\.1/);
  await assert.rejects(assertSafeTarget('http://api.test', ['api.test'], async () => { throw new Error('nxdomain'); }), /did not resolve/);
  await assert.rejects(assertSafeTarget('http://169.254.169.254/', ['169.254.169.254'], to()), /169\.254\.169\.254/);
  assert.ok((await assertSafeTarget('http://api.test', ['api.test'], to('93.184.216.34'))).href);
  assert.ok(await assertSafeTarget('http://api.test', [{ host: 'api.test', allowPrivate: true }], to('127.0.0.1')));
  assert.ok(!isPrivateAddress('93.184.216.34') && !isPrivateAddress('2606:2800:220:1::1'));
  const p = project({ fuzz: { allowHosts: ['api.test'] } });
  await assert.rejects(runFuzz(p.cwd, { spec: 'openapi.json', baseUrl: 'http://api.test', env: p.env, resolver: to('127.0.0.1') }), /resolves to 127\.0\.0\.1/);
  const q = project({ fuzz: { allowHosts: [{ host: 'api.test', allowPrivate: true }] } });
  assert.equal((await runFuzz(q.cwd, { spec: 'openapi.json', baseUrl: 'http://api.test', env: q.env, resolver: to('127.0.0.1') })).findings.length, 0);
});

test('load and scan call the same guard', async () => {
  const cfg = { ...LOAD_DEFAULTS, baseUrl: 'http://app.test', allowHosts: [] };
  await assert.rejects(assertAllowedResolved('http://app.test', cfg, to('169.254.169.254')), /resolves to 169\.254\.169\.254/);
  assert.ok(await assertAllowedResolved('http://app.test', cfg, to('93.184.216.34')));
  await assert.rejects(assertResolvedTarget('http://app.test', ['app.test'], to('127.0.0.1')), /resolves to/);
});

test('a finding with a token in location.url is stored scrubbed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kaas-qa-find-'));
  writeFindings(dir, [{ schema: 'finding.v1', id: 'f1', run_id: 'r1', mode: 'security', kind: 'zap-alert', severity: 'minor', title: 't', fingerprint: 'fp', location: { url: 'https://a.test/x?token=abc123secret&page=2' }, evidence_refs: [] }]);
  const [f] = readFindings(dir, 'r1');
  assert.ok(!f!.location!.url!.includes('abc123secret'), f!.location!.url);
  assert.ok(f!.location!.url!.includes('page=2'));
});

test('readFindings refuses . and .. as a run id, so a run cannot read the folder above it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kaas-qa-dots-'));
  const f = { schema: 'finding.v1', id: 'up', run_id: 'r1', mode: 'security', kind: 'zap-alert', severity: 'minor', title: 't', fingerprint: 'fp', location: {}, evidence_refs: [] };
  mkdirSync(join(dir, '.kaas-qa'), { recursive: true });
  writeFileSync(join(dir, '.kaas-qa', 'up.json'), JSON.stringify(f));
  mkdirSync(join(dir, '.kaas-qa', 'findings'), { recursive: true });
  writeFileSync(join(dir, '.kaas-qa', 'findings', 'up.json'), JSON.stringify(f));
  assert.deepEqual(readFindings(dir, '..'), []);
  assert.deepEqual(readFindings(dir, '.'), []);
});
