// A15: digest and alerts to a local fake webhook. No network.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { FindingV1 } from '../src/contracts/index.ts';
import notify from '../src/cli/commands/notify.ts';
import { writeFindings } from '../src/modes/index.ts';

const finding = (id: string, severity: FindingV1['severity'], title: string, extra: Partial<FindingV1> = {}): FindingV1 => ({
  schema: 'finding.v1', id, run_id: 'r1', mode: 'api', kind: 'server-error', severity, title, fingerprint: id, evidence_refs: [], ...extra,
});

async function setup(kind: 'slack' | 'teams', status = 200) {
  const bodies: string[] = [];
  const server = createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      bodies.push(b);
      res.statusCode = status;
      res.end('ok');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const cwd = mkdtempSync(join(tmpdir(), 'notify-'));
  writeFileSync(join(cwd, 'hook.txt'), `http://127.0.0.1:${port}/hook-secret-path\n`);
  writeFileSync(join(cwd, 'kaas-qa.config.json'), JSON.stringify({ notify: { kind, webhook_file: 'hook.txt', run_url: 'https://qa.acme.dev/runs/{run}' } }));
  writeFileSync(join(cwd, 'run.json'), JSON.stringify({ schema: 'run.v1', id: 'r1', trigger: 'manual', target_url: 'http://x', commit: 'abc', cache_mode: 'live', started_at: '2026-01-01T00:00:00Z', cases: [] }));
  writeFindings(cwd, [
    finding('f1', 'critical', 'Checkout returns 500', { trace_id: 'claude-opus-5-5 trace' }),
    finding('f2', 'major', 'Slow search'), finding('f3', 'minor', 'a'), finding('f4', 'minor', 'b'),
    finding('f5', 'info', 'c'), finding('f6', 'info', 'd-sixth'), finding('f7', 'major', 'Gone', { status: 'resolved' }),
  ]);
  return { bodies, cwd, close: () => server.close() };
}

async function run(cwd: string, argv: string[]) {
  const out: string[] = [], err: string[] = [];
  const code = await notify.run({ argv, cwd, out: (l) => out.push(l), err: (l) => err.push(l) });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

test('notify: slack digest has counts, top five open findings and a run link', async () => {
  const s = await setup('slack');
  const r = await run(s.cwd, ['--digest', 'run.json']);
  s.close();
  assert.equal(r.code, 0, r.err);
  const text = JSON.parse(s.bodies[0] as string).text as string;
  assert.match(text, /critical 1, major 1, minor 2, info 2/);
  assert.match(text, /Checkout returns 500/);
  assert.equal(text.split('\n').filter((l) => l.startsWith('- ')).length, 5);
  assert.doesNotMatch(text, /Gone|d-sixth/);
  assert.match(text, /https:\/\/qa\.acme\.dev\/runs\/r1/);
});

test('notify: no model name, token or cost appears in the body', async () => {
  const s = await setup('teams');
  await run(s.cwd, ['--digest', 'run.json']);
  await run(s.cwd, ['--finding', 'f1']);
  s.close();
  assert.equal(s.bodies.length, 2);
  for (const b of s.bodies) {
    assert.equal(JSON.parse(b)['@type'], 'MessageCard');
    assert.doesNotMatch(b, /claude|opus|sonnet|haiku|model|token|cost|\$\d/i);
  }
});

test('notify: a failing webhook exits 1 and never prints the URL', async () => {
  const s = await setup('slack', 500);
  const r = await run(s.cwd, ['--finding', 'f2']);
  s.close();
  assert.equal(r.code, 1);
  assert.match(r.err, /status 500/);
  assert.doesNotMatch(r.err + r.out, /hook-secret-path|127\.0\.0\.1/);
});

test('notify: bad arguments and --help', async () => {
  const s = await setup('slack');
  s.close();
  assert.equal((await run(s.cwd, [])).code, 1);
  assert.equal((await run(s.cwd, ['--finding', 'nope'])).code, 1);
  const h = await run(s.cwd, ['--help']);
  assert.equal(h.code, 0);
  assert.match(h.out, /^usage: kaas-qa notify/);
});
