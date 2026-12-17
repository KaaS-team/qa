// Hurl mode: the model compiles a flow, a fake hurl script reports, findings are written, and no secret reaches the cURL export.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compilePrompt, findFlows, maskSecrets, runFlows, toCurl } from '../src/api/hurl.ts';
import { readFindings } from '../src/modes/index.ts';
import { RecordedModelClient } from './fakes/recorded-model.ts';

const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.sup3rS3cretTok3n';
const HURL = `POST {{base_url}}/orders
Authorization: Bearer ${TOKEN}
Content-Type: application/json
{"item":"widget","api_key":"k-12345678"}
HTTP 201

GET {{base_url}}/orders/1
Authorization: Bearer ${TOKEN}
HTTP 200
`;

function setup(report: unknown, code: number) {
  const cwd = mkdtempSync(join(tmpdir(), 'kaas-qa-hurl-'));
  mkdirSync(join(cwd, 'qa'));
  writeFileSync(join(cwd, 'qa', 'orders.api.md'), '# Orders\nCreate an order, then fetch it.\n');
  const bin = join(cwd, 'hurl');
  // The fake finds --report-json's directory and writes the canned report there.
  writeFileSync(bin, `#!/bin/sh\nwhile [ $# -gt 0 ]; do if [ "$1" = "--report-json" ]; then mkdir -p "$2"; cat > "$2/report.json" <<'EOF2'\n${JSON.stringify(report)}\nEOF2\nfi; shift; done\nexit ${code}\n`);
  chmodSync(bin, 0o755);
  const flows = findFlows(['qa'], cwd);
  const model = new RecordedModelClient({ [compilePrompt(flows[0]!)]: '```\n' + HURL + '```' });
  return { cwd, bin, flows, model, env: { PATH: '/usr/bin:/bin', KAAS_QA_HURL_BIN: bin } as NodeJS.ProcessEnv };
}

test('a bearer token and secret fields never appear in the cURL export or the saved hurl file', async () => {
  const { cwd, flows, model, env } = setup([{ success: true, entries: [] }], 0);
  const [r] = await runFlows(flows, { cwd, baseUrl: 'http://x', model, runId: 'r1', env });
  const curl = readFileSync(r!.curlPath, 'utf8');
  assert.match(curl, /curl -X POST/);
  assert.equal(curl.split('\n').filter((l) => l.startsWith('curl')).length, 2);
  for (const secret of [TOKEN, 'k-12345678']) {
    assert.ok(!curl.includes(secret));
    assert.ok(!readFileSync(r!.hurlPath, 'utf8').includes(secret));
  }
  assert.ok(r!.passed);
});

test('a failed assert on a 500 becomes a server-error finding, and a 401 expectation that holds is a pass', async () => {
  const failing = setup(
    [{ success: false, entries: [{ index: 1, calls: [{ request: { method: 'POST', url: 'http://x/orders' }, response: { status: 500 } }], asserts: [{ success: false, message: 'actual 500' }] }] }],
    4,
  );
  const [bad] = await runFlows(failing.flows, { cwd: failing.cwd, baseUrl: 'http://x', model: failing.model, runId: 'r2', env: failing.env });
  assert.equal(bad!.passed, false);
  const stored = readFindings(failing.cwd, 'r2');
  assert.deepEqual([stored.length, stored[0]!.kind, stored[0]!.mode, stored[0]!.location?.endpoint], [1, 'server-error', 'api', 'POST /orders']);

  const negative = setup([{ success: true, entries: [{ index: 1, calls: [{ response: { status: 401 } }], asserts: [{ success: true }] }] }], 0);
  const [ok] = await runFlows(negative.flows, { cwd: negative.cwd, baseUrl: 'http://x', model: negative.model, runId: 'r3', env: negative.env });
  assert.ok(ok!.passed);
  assert.equal(readFindings(negative.cwd, 'r3').length, 0);
});

test('a hurl crash with no report is a run-error finding, a missing hurl is named, and a chatty model reply is refused', async () => {
  const crash = setup([], 2);
  const [r] = await runFlows(crash.flows, { cwd: crash.cwd, baseUrl: 'http://x', model: crash.model, runId: 'r4', env: crash.env });
  assert.equal(r!.findings[0]!.kind, 'run-error');
  await assert.rejects(runFlows(crash.flows, { cwd: crash.cwd, baseUrl: 'http://x', model: crash.model, runId: 'r5', env: { PATH: '/nonexistent' } }), /hurl is not installed/);
  const chatty = new RecordedModelClient({ [compilePrompt(crash.flows[0]!)]: 'Sure! Here is your test.' });
  await assert.rejects(runFlows(crash.flows, { cwd: crash.cwd, baseUrl: 'http://x', model: chatty, runId: 'r6', env: crash.env, compileOnly: true }), /did not return a Hurl file/);
});

test('maskSecrets and toCurl mask inline tokens', () => {
  assert.ok(!maskSecrets(`Bearer ${TOKEN}`).includes(TOKEN));
  assert.ok(!toCurl(HURL).map((s) => s.line).join('\n').includes('sup3rS3cret'));
});

test('hurl --help exits 0 and prints the usage; bad args exit 2', async () => {
  const cmd = (await import('../src/cli/commands/hurl.ts')).default;
  const lines: string[] = [];
  const ctx = (argv: string[]) => ({ argv, cwd: process.cwd(), out: (l: string) => lines.push(l), err: (l: string) => lines.push(l) });
  assert.equal(await cmd.run(ctx(['--help'])), 0);
  assert.match(lines[0]!, /^usage: kaas-qa hurl/);
  assert.equal(await cmd.run(ctx([])), 2);
});
