// B19 security review: secrets in evidence and findings, and SSRF guards on API, load and scan targets.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { isSensitiveKey, redactBody, redactJson, redactText, defaultRules } from '../src/redact/index.ts';
import { writeFindings } from '../src/modes/index.ts';
import { assertAllowed as loadAllowed } from '../src/load/index.ts';
import { LOAD_DEFAULTS } from '../src/load/config.ts';
import { assertAllowed as scanAllowed, TargetRefused } from '../src/security/index.ts';
import { writeEvidenceFile } from '../src/redact/index.ts';

const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123_-xyz';
const GH = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
const AWS = 'AKIAIOSFODNN7EXAMPLE';
const SK = 'sk_live_abcdef1234567890abcd';

test('secrets with a known shape are scrubbed from free text', () => {
  const text = `jwt ${JWT} gh ${GH} aws ${AWS} key ${SK} -----BEGIN RSA PRIVATE KEY-----\nMIIBOgIBAAJB\n-----END RSA PRIVATE KEY-----`;
  const out = redactText(text);
  for (const s of [JWT, GH, AWS, SK, 'MIIBOgIBAAJB']) assert.ok(!out.includes(s), `${s} survived`);
});

test('credentials in URLs and query strings are scrubbed', () => {
  const out = redactText('GET https://admin:s3cretpw@db.example.com/x?api_key=abc123&token=zzz999&page=2');
  assert.ok(!out.includes('s3cretpw') && !out.includes('abc123') && !out.includes('zzz999'), out);
  assert.ok(out.includes('page=2'), 'harmless params stay');
});

test('key=value and quoted pairs in logs are scrubbed', () => {
  const out = redactText(`login failed password="hunter2x" client_secret: topsecretvalue`);
  assert.ok(!out.includes('hunter2x') && !out.includes('topsecretvalue'), out);
});

test('compound header and key names count as sensitive', () => {
  for (const k of ['X-Auth-Token', 'accessToken', 'X-CSRF-Token', 'proxy-authorization', 'dbPassword', 'AWS_SECRET_ACCESS_KEY']) {
    assert.ok(isSensitiveKey(k, new Set(defaultRules.keys)), k);
  }
  assert.ok(!isSensitiveKey('title', new Set(defaultRules.keys)));
  const out = JSON.stringify(redactJson({ headers: { 'X-Auth-Token': 'tok-12345678', accept: 'json' } }));
  assert.ok(!out.includes('tok-12345678') && out.includes('json'));
});

test('HAR header pairs are scrubbed by name', () => {
  const out = JSON.stringify(redactJson({ headers: [{ name: 'Authorization', value: 'opaque-value-1' }, { name: 'Accept', value: 'text/html' }] }));
  assert.ok(!out.includes('opaque-value-1'), out);
  assert.ok(out.includes('text/html'));
});

test('form bodies scrub compound field names', () => {
  const out = redactBody('csrfToken=abc999&user=bob', 'application/x-www-form-urlencoded');
  assert.ok(!out.includes('abc999') && out.includes('user=bob'), out);
});

test('evidence files and findings never keep these secrets', () => {
  const root = mkdtempSync(join(tmpdir(), 'kaas-b19-'));
  writeEvidenceFile(root, 'net/a.json', JSON.stringify({ url: `https://u:pw12345@h.example.com/?token=${GH}`, body: JWT }));
  writeEvidenceFile(root, 'console.log', `boot ${AWS} ${SK}`);
  for (const f of ['net/a.json', 'console.log']) {
    const t = readFileSync(join(root, f), 'utf8');
    for (const s of [GH, JWT, AWS, SK, 'pw12345']) assert.ok(!t.includes(s), `${f} kept ${s}`);
  }
  writeFindings(root, [
    { schema: 'finding.v1', id: 'f1', run_id: 'r1', mode: 'security', kind: 'zap-alert', severity: 'major', title: `leak ${GH}`, detail: `at https://a:pw12345@h/?api_key=${SK}`, fingerprint: 'fp', evidence_refs: [] },
  ]);
  const dir = join(root, '.kaas-qa', 'findings', 'r1');
  const stored = readFileSync(join(dir, readdirSync(dir)[0]!), 'utf8');
  for (const s of [GH, SK, 'pw12345']) assert.ok(!stored.includes(s), `finding kept ${s}`);
});

test('SSRF: load and scan targets refuse userinfo tricks, other hosts and non-http schemes', () => {
  const cfg = { ...LOAD_DEFAULTS, baseUrl: 'https://app.example.com', allowHosts: [] };
  assert.equal(loadAllowed('https://app.example.com/x', cfg).host, 'app.example.com');
  for (const bad of ['https://app.example.com@169.254.169.254/', 'http://169.254.169.254/', 'http://localhost:9/', 'file:///etc/passwd', 'https://app.example.com.evil.test/']) {
    assert.throws(() => loadAllowed(bad, cfg), bad);
  }
  assert.throws(() => loadAllowed('https://app.example.com/', { ...LOAD_DEFAULTS }), 'no config fails closed');
  const allow = ['https://staging.example.com'];
  assert.equal(scanAllowed('https://staging.example.com/a', allow).origin, 'https://staging.example.com');
  for (const bad of ['https://staging.example.com@169.254.169.254/', 'http://staging.example.com/', 'http://127.0.0.1/', 'ftp://staging.example.com/']) {
    assert.throws(() => scanAllowed(bad, allow), TargetRefused, bad);
  }
  assert.throws(() => scanAllowed('https://staging.example.com/', []), TargetRefused);
});

test('an Authorization header line loses the token, not just the scheme word', () => {
  const out = redactText('Authorization: Bearer opaque-token-value-1');
  assert.ok(!out.includes('opaque-token-value-1'), out);
});
