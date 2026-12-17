// The security smoke test: a recorded ZAP report becomes findings, an unlisted target is refused, and the scan is passive.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readFindings } from '../src/modes/index.ts';
import { assertAllowed, findingsFromReport, runSecurity, TargetRefused } from '../src/security/index.ts';

const REPORT = {
  site: [
    {
      '@name': 'http://app.test',
      alerts: [
        { pluginid: '10038', alertRef: '10038-1', name: 'Content Security Policy Header Not Set', riskcode: '2', desc: '<p>CSP missing.</p>', solution: '<p>Set it.</p>', instances: [{ uri: 'http://app.test/', method: 'GET' }, { uri: 'http://app.test/a', method: 'GET' }] },
        { pluginid: '10202', alertRef: '10202', name: 'Absence of Anti-CSRF Tokens', riskcode: '1', instances: [{ uri: 'http://app.test/form' }] },
        { pluginid: '90000', alertRef: '90000', name: 'Injected thing', riskcode: '3', instances: [] },
        { pluginid: '10109', alertRef: '10109', name: 'Modern Web Application', riskcode: '0', instances: [{ uri: 'http://app.test/' }] },
      ],
    },
  ],
};

const tmp = () => mkdtempSync(join(tmpdir(), 'kaas-qa-sec-'));

/** A fake zap-baseline.py: records its args and writes the recorded report, exit 2 like a scan with warnings. */
function fakeZap(dir: string): string {
  const bin = join(dir, 'zap-baseline.py');
  writeFileSync(join(dir, 'report.src.json'), JSON.stringify(REPORT));
  writeFileSync(bin, `#!/bin/sh\necho "$@" > "${dir}/args.txt"\n/bin/cp "${dir}/report.src.json" report.json\nexit 2\n`);
  chmodSync(bin, 0o755);
  return bin;
}

test('a recorded ZAP report becomes findings with severity from the risk code', () => {
  const f = findingsFromReport(REPORT, 'r1', 'ref.json');
  assert.deepEqual(f.map((x) => x.severity), ['major', 'minor', 'critical', 'info']);
  assert.ok(f.every((x) => x.mode === 'security' && x.kind === 'zap-alert'));
  assert.match(f[0]!.detail!, /2 places affected/);
  assert.equal(f[0]!.fingerprint, 'security:10038-1:http://app.test');
  assert.throws(() => findingsFromReport({}, 'r1', 'x'), /ZAP/);
});

test('an unlisted target is refused, and so is a non-http one', () => {
  const allowed = ['https://staging.example.com'];
  assert.equal(assertAllowed('https://staging.example.com/login', allowed).origin, 'https://staging.example.com');
  assert.throws(() => assertAllowed('https://prod.example.com', allowed), TargetRefused);
  assert.throws(() => assertAllowed('https://staging.example.com.evil.io', allowed), TargetRefused);
  assert.throws(() => assertAllowed('file:///etc/passwd', allowed), TargetRefused);
  assert.throws(() => assertAllowed('https://staging.example.com', []), TargetRefused);
});

test('runSecurity refuses an unlisted target without running the tool, and scans a listed one passively', async () => {
  const cwd = tmp();
  const bindir = tmp();
  fakeZap(bindir);
  const env = { PATH: bindir };
  await assert.rejects(runSecurity({ cwd, target: 'http://app.test', env }), TargetRefused);
  assert.equal(readFindings(cwd).length, 0);

  writeFileSync(join(cwd, 'kaas-qa.config.json'), JSON.stringify({ security: { allowed_targets: ['http://app.test'] } }));
  const r = await runSecurity({ cwd, target: 'http://app.test', runId: 'sec-1', env, resolver: async () => ['93.184.216.34'] });
  assert.equal(r.findings.length, 4);
  assert.equal(readFindings(cwd, 'sec-1').length, 4);
  const args = (await import('node:fs')).readFileSync(join(bindir, 'args.txt'), 'utf8');
  assert.match(args, /-t http:\/\/app\.test\//);
  assert.doesNotMatch(args, /(^| )-a( |$)|active|attack/i);
});

test('the security command prints usage on --help and exits 1 for a refused target', async () => {
  const cmd = (await import('../src/cli/commands/security.ts')).default;
  const lines: string[] = [];
  const ctx = (argv: string[], cwd: string) => ({ argv, cwd, out: (l: string) => lines.push(l), err: (l: string) => lines.push(l) });
  assert.equal(await cmd.run(ctx(['--help'], tmp())), 0);
  assert.match(lines[0]!, /^usage: kaas-qa security/);
  assert.equal(await cmd.run(ctx(['--target', 'http://nope.test'], tmp())), 1);
  assert.match(lines.at(-1)!, /not allowlisted/);
});

test('a listed name that resolves to the metadata address is refused before ZAP runs; allowPrivate lets 127.0.0.1 through', async () => {
  const cwd = tmp();
  const bindir = tmp();
  fakeZap(bindir);
  const env = { PATH: bindir };
  writeFileSync(join(cwd, 'kaas-qa.config.json'), JSON.stringify({ security: { allowed_targets: ['http://app.test'] } }));
  await assert.rejects(runSecurity({ cwd, target: 'http://app.test', env, resolver: async () => ['169.254.169.254'] }), /169\.254\.169\.254/);
  assert.equal(existsSync(join(bindir, 'args.txt')), false);

  writeFileSync(join(cwd, 'kaas-qa.config.json'), JSON.stringify({ security: { allowed_targets: [{ host: 'http://127.0.0.1:3000', allowPrivate: true }] } }));
  const r = await runSecurity({ cwd, target: 'http://127.0.0.1:3000', runId: 'sec-2', env });
  assert.equal(r.findings.length, 4);
  writeFileSync(join(cwd, 'kaas-qa.config.json'), JSON.stringify({ security: { allowed_targets: ['http://127.0.0.1:3000'] } }));
  await assert.rejects(runSecurity({ cwd, target: 'http://127.0.0.1:3000', env }), TargetRefused);
});
