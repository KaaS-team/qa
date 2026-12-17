// Report export: Allure files match fixtures, attachments copy, and OTLP spans reach a local HTTP server.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import report from '../src/cli/commands/report.ts';
import { loadRun, writeAllure } from '../src/report/index.ts';

function setup() {
  const cwd = mkdtempSync(join(tmpdir(), 'kaas-qa-report-'));
  const state = join(cwd, '.kaas-qa');
  mkdirSync(join(state, 'runs'), { recursive: true });
  mkdirSync(join(state, 'evidence', 'r1'), { recursive: true });
  writeFileSync(join(cwd, 'shot.png'), 'PNG');
  const run = {
    schema: 'run.v1', id: 'r1', trigger: 'manual', target_url: 'https://app.test', commit: 'abc1234', cache_mode: 'replay',
    started_at: '2026-01-01T00:00:00.000Z',
    cases: [
      { test_id: 'login', status: 'passed', duration_ms: 1500, cache_hit: true },
      { test_id: 'checkout', status: 'failed', duration_ms: 900 },
      { test_id: 'crash', status: 'error' },
    ],
  };
  writeFileSync(join(state, 'runs', 'r1.json'), JSON.stringify(run));
  const evidence = {
    schema: 'evidence.v1', run_id: 'r1', test_id: 'login',
    steps: [
      { index: 0, text: 'Open the login page', screenshot_path: 'shot.png', started_at: '2026-01-01T00:00:01.000Z', duration_ms: 400, console: [], network: [] },
      { index: 1, text: 'Sign in with Bearer abcdefghijklmnop1234', started_at: '2026-01-01T00:00:02.000Z', duration_ms: 600, console: [], network: [] },
    ],
  };
  writeFileSync(join(state, 'evidence', 'r1', 'login.json'), JSON.stringify(evidence));
  return cwd;
}

const results = (dir: string) => readdirSync(dir).filter((f) => f.endsWith('-result.json')).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')));

test('allure results map status, steps and attachments', () => {
  const cwd = setup();
  const dir = join(cwd, 'out');
  writeAllure(cwd, loadRun(cwd), dir);
  const by = Object.fromEntries(results(dir).map((r) => [r.name, r]));
  assert.equal(by.login.status, 'passed');
  assert.equal(by.checkout.status, 'failed');
  assert.equal(by.crash.status, 'broken');
  assert.equal(by.login.stop - by.login.start, 1500);
  assert.deepEqual(by.login.steps.map((s: { name: string }) => s.name.slice(0, 12)), ['Open the log', 'Sign in with']);
  assert.doesNotMatch(JSON.stringify(by.login), /abcdefghijklmnop1234/);
  const att = by.login.steps[0].attachments[0];
  assert.equal(att.type, 'image/png');
  assert.equal(readFileSync(join(dir, att.source), 'utf8'), 'PNG');
  assert.equal(by.login.uuid, results(dir).find((r) => r.name === 'login').uuid);
});

test('an evidence path outside the project is not copied', () => {
  const cwd = setup();
  const p = join(cwd, '.kaas-qa', 'evidence', 'r1', 'login.json');
  const ev = JSON.parse(readFileSync(p, 'utf8'));
  ev.steps[0].screenshot_path = '../../etc/passwd';
  writeFileSync(p, JSON.stringify(ev));
  const dir = join(cwd, 'out');
  writeAllure(cwd, loadRun(cwd), dir);
  assert.equal(readdirSync(dir).filter((f) => f.includes('attachment')).length, 0);
});

test('otel sends one span per case to /v1/traces', async () => {
  const cwd = setup();
  const bodies: { url: string; body: any }[] = [];
  const server = createServer((req, res) => {
    let b = '';
    req.on('data', (d) => (b += d));
    req.on('end', () => {
      bodies.push({ url: req.url ?? '', body: JSON.parse(b) });
      res.end('{}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  const lines: string[] = [];
  const code = await report.run({ argv: ['--otel', `http://127.0.0.1:${port}`], cwd, out: (l) => lines.push(l), err: (l) => lines.push(l) });
  server.close();
  assert.equal(code, 0);
  assert.equal(bodies[0]?.url, '/v1/traces');
  const spans = bodies[0]?.body.resourceSpans[0].scopeSpans[0].spans;
  assert.equal(spans.length, 3);
  assert.equal(new Set(spans.map((s: any) => s.traceId)).size, 1);
  assert.deepEqual(spans.map((s: any) => s.status.code), [1, 2, 2]);
  assert.match(lines.join('\n'), /Sent 3 span/);
});

test('cli needs an output, fails on an unknown run, and the otel failure exits 1', async () => {
  const cwd = setup();
  const io = () => { const l: string[] = []; return { l, out: (x: string) => l.push(x), err: (x: string) => l.push(x) }; };
  let c = io();
  assert.equal(await report.run({ argv: [], cwd, ...c }), 1);
  c = io();
  assert.equal(await report.run({ argv: ['--allure', 'o', '--run', 'nope'], cwd, ...c }), 1);
  c = io();
  assert.equal(await report.run({ argv: ['--otel', 'ftp://x'], cwd, ...c }), 1);
  c = io();
  assert.equal(await report.run({ argv: ['--allure', 'o'], cwd, ...c }), 0);
  assert.ok(existsSync(join(cwd, 'o')));
});
