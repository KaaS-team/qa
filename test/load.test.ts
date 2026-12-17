// Load mode: the generated k6 script, the host allowlist, and findings from a recorded k6 summary via a fake k6.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { assertAllowed, buildScript, runLoad, targetsFromFlow, targetsFromSpec } from '../src/load/index.ts';
import { readFindings } from '../src/modes/index.ts';

const tmp = () => mkdtempSync(join(tmpdir(), 'kaas-qa-load-'));

const spec = {
  openapi: '3.0.0',
  paths: {
    '/items': { get: { responses: { '200': { description: 'ok' } } }, post: { requestBody: { content: { 'application/json': { schema: { type: 'object' } } } }, responses: { '201': { description: 'made' } } } },
    '/items/{id}': { get: { parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }], responses: { '200': { description: 'ok' } } } },
  },
};

const failed = {
  metrics: {
    http_req_duration: { 'p(95)': 1250.5, avg: 400, thresholds: { 'p(95)<500': { ok: false } } },
    http_req_failed: { value: 0, passes: 0, fails: 100, thresholds: { 'rate<0.01': { ok: true } } },
  },
};
const passed = { metrics: { http_req_duration: { 'p(95)': 90, thresholds: { 'p(95)<500': { ok: true } } } } };

/** A fake k6 that copies a recorded summary to --summary-export and exits like k6 would. */
function fakeK6(dir: string, summary: unknown, exit: number): string {
  const rec = join(dir, 'recorded.json');
  writeFileSync(rec, JSON.stringify(summary));
  const bin = join(dir, 'k6');
  writeFileSync(bin, `#!/bin/sh\nfor a in "$@"; do case "$a" in --summary-export=*) cp '${rec}' "\${a#*=}";; esac; done\nexit ${exit}\n`);
  chmodSync(bin, 0o755);
  return bin;
}

function workspace(load: Record<string, unknown>): string {
  const cwd = tmp();
  writeFileSync(join(cwd, 'kaas-qa.config.json'), JSON.stringify({ load }));
  writeFileSync(join(cwd, 'openapi.json'), JSON.stringify(spec));
  return cwd;
}

test('the script has stages and p95 and error-rate thresholds, and only GET operations from a spec', () => {
  const targets = targetsFromSpec(spec);
  assert.deepEqual(targets.map((t) => t.path), ['/items', '/items/1']);
  const script = buildScript({ baseUrl: 'http://localhost:3000/', targets, vus: 5, durationSeconds: 30, p95Ms: 500, errorRate: 0.02 });
  assert.match(script, /"stages"/);
  assert.match(script, /p\(95\)<500/);
  assert.match(script, /rate<0.02/);
  assert.match(script, /const BASE = "http:\/\/localhost:3000"/);
});

test('a flow loads the paths its steps name, or the home page', () => {
  const md = '# T\n\n## Steps\n\n1. Open /pricing\n2. GET /api/outbox?to=a\n\n## Expectations\n\n- see /ignored\n';
  assert.deepEqual(targetsFromFlow(md).map((t) => t.path), ['/pricing', '/api/outbox?to=a']);
  assert.deepEqual(targetsFromFlow('# T\n\n## Steps\n\n1. Sign in\n').map((t) => t.path), ['/']);
});

test('a target outside the base URL and allowlist is refused, before k6 runs', async () => {
  const cfg = { baseUrl: 'http://127.0.0.1:3000', allowHosts: ['staging.example.com'], p95Ms: 800, errorRate: 0.01, vus: 1, durationSeconds: 10 };
  assert.doesNotThrow(() => assertAllowed('http://127.0.0.1:3000/x', cfg));
  assert.doesNotThrow(() => assertAllowed('https://staging.example.com/x', cfg));
  assert.throws(() => assertAllowed('https://prod.example.com', cfg), /not the configured base URL/);
  assert.throws(() => assertAllowed('http://127.0.0.1:3001', cfg), /Refusing/);
  assert.throws(() => assertAllowed('http://anything.test', { ...cfg, baseUrl: undefined, allowHosts: [] }));

  const dir = tmp();
  const cwd = workspace({ baseUrl: 'http://127.0.0.1:3000', allowHosts: [{ host: '127.0.0.1:3000', allowPrivate: true }] });
  const prev = process.env['KAAS_QA_K6_BIN'];
  process.env['KAAS_QA_K6_BIN'] = fakeK6(dir, passed, 0);
  try {
    const r = await runLoad(['--spec', 'openapi.json', '--base-url', 'https://evil.example.com'], cwd);
    assert.equal(r.code, 1);
    assert.match(r.lines.join('\n'), /Refusing to load/);
    assert.equal(readFindings(cwd).length, 0);
  } finally {
    if (prev === undefined) delete process.env['KAAS_QA_K6_BIN'];
    else process.env['KAAS_QA_K6_BIN'] = prev;
  }
});

test('a broken threshold becomes a load finding and exit 1; a clean summary exits 0', async () => {
  const dir = tmp();
  const cwd = workspace({ baseUrl: 'http://127.0.0.1:3000', allowHosts: [{ host: '127.0.0.1:3000', allowPrivate: true }] });
  const prev = process.env['KAAS_QA_K6_BIN'];
  try {
    process.env['KAAS_QA_K6_BIN'] = fakeK6(dir, failed, 99);
    const r = await runLoad(['--spec', 'openapi.json', '--run', 'r1'], cwd);
    assert.equal(r.code, 1);
    const found = readFindings(cwd, 'r1');
    assert.equal(found.length, 1);
    assert.equal(found[0]!.mode, 'load');
    assert.equal(found[0]!.kind, 'threshold');
    assert.match(found[0]!.title, /http_req_duration/);
    assert.match(found[0]!.detail ?? '', /1250/);
    assert.equal(JSON.parse(readFileSync(join(cwd, '.kaas-qa/load/r1/summary.json'), 'utf8')).metrics.http_req_duration['p(95)'], 1250.5);

    process.env['KAAS_QA_K6_BIN'] = fakeK6(dir, passed, 0);
    const ok = await runLoad(['--spec', 'openapi.json', '--run', 'r2'], cwd);
    assert.equal(ok.code, 0);
    assert.equal(readFindings(cwd, 'r2').length, 0);

    process.env['KAAS_QA_K6_BIN'] = fakeK6(dir, passed, 1);
    assert.equal((await runLoad(['--spec', 'openapi.json', '--run', 'r3'], cwd)).code, 1);
  } finally {
    if (prev === undefined) delete process.env['KAAS_QA_K6_BIN'];
    else process.env['KAAS_QA_K6_BIN'] = prev;
  }
});

test('a missing k6 says how to install it', async () => {
  const cwd = workspace({ baseUrl: 'http://127.0.0.1:3000', allowHosts: [{ host: '127.0.0.1:3000', allowPrivate: true }] });
  const prevBin = process.env['KAAS_QA_K6_BIN'];
  const prevPath = process.env['PATH'];
  delete process.env['KAAS_QA_K6_BIN'];
  process.env['PATH'] = tmp();
  try {
    const r = await runLoad(['--spec', 'openapi.json'], cwd);
    assert.equal(r.code, 1);
    assert.match(r.lines[0]!, /k6 is not installed/);
  } finally {
    process.env['PATH'] = prevPath;
    if (prevBin !== undefined) process.env['KAAS_QA_K6_BIN'] = prevBin;
  }
});

test('load --help exits 0 with the usage', () => {
  const r = spawnSync(process.execPath, ['src/cli/bin.ts', 'load', '--help'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /usage: kaas-qa load/);
});

test('a listed name that resolves to the metadata address is refused before k6 runs; allowPrivate lets 127.0.0.1 through', async () => {
  const dir = tmp();
  const prev = process.env['KAAS_QA_K6_BIN'];
  process.env['KAAS_QA_K6_BIN'] = fakeK6(dir, passed, 0);
  try {
    const cwd = workspace({ baseUrl: 'http://app.test' });
    const r = await runLoad(['--spec', 'openapi.json', '--run', 'meta'], cwd, { resolver: async () => ['169.254.169.254'] });
    assert.equal(r.code, 1);
    assert.match(r.lines.join('\n'), /169\.254\.169\.254/);
    assert.equal(existsSync(join(cwd, '.kaas-qa/load/meta')), false);

    const priv = workspace({ baseUrl: 'http://127.0.0.1:3000', allowHosts: [{ host: '127.0.0.1:3000', allowPrivate: true }] });
    assert.equal((await runLoad(['--spec', 'openapi.json', '--run', 'ok'], priv, { resolver: async () => ['127.0.0.1'] })).code, 0);
    const noFlag = workspace({ baseUrl: 'http://127.0.0.1:3000' });
    assert.equal((await runLoad(['--spec', 'openapi.json'], noFlag)).code, 1);
  } finally {
    if (prev === undefined) delete process.env['KAAS_QA_K6_BIN'];
    else process.env['KAAS_QA_K6_BIN'] = prev;
  }
});
