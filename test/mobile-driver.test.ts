// The mobile driver against a fake mobile-mcp script: actions become device calls, secure values stay out of the
// snapshot, a run writes run.v1 with mode mobile and a finding per failure, and a missing tool says how to install it.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { validate } from '../src/contracts/index.ts';
import { MobileDriver, launchMobileDriver, parseElements, runMobile } from '../src/mobile/index.ts';
import { readFindings } from '../src/modes/index.ts';
import type { ModelClient } from '../src/runner/model.ts';
import { LocatorError } from '../src/runner/types.ts';
import mobile, { parseMobileArgs } from '../src/cli/commands/mobile.ts';

/** The stand-in for mobile-mcp: newline-delimited JSON-RPC on stdio, one tiny app. Calls are appended to FAKE_MCP_LOG. */
const FAKE = `#!/usr/bin/env node
// A stand-in for mobile-mcp: newline-delimited JSON-RPC on stdio, one tiny app. Calls are appended to FAKE_MCP_LOG.
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

let signedIn = false;
const log = (o) => process.env.FAKE_MCP_LOG && appendFileSync(process.env.FAKE_MCP_LOG, JSON.stringify(o) + '\\n');
const el = (type, label, x, y, extra = {}) => ({ type, label, coordinates: { x, y, width: 100, height: 40 }, ...extra });
const png = Buffer.from('iVBORw0KGgo=', 'base64').toString('base64');

const tools = {
  mobile_install_app: () => 'installed',
  mobile_launch_app: () => 'launched',
  mobile_click_on_screen_at_coordinates: (a) => {
    if (a.x === 150 && a.y === 220) signedIn = true;
    return 'clicked';
  },
  mobile_type_keys: () => 'typed',
  mobile_press_button: () => 'pressed',
  mobile_list_elements_on_screen: () => 'Found these elements on screen: ' + JSON.stringify(
    signedIn
      ? [el('XCUIElementTypeStaticText', 'Welcome back', 100, 100)]
      : [el('XCUIElementTypeTextField', 'Email', 100, 100, { identifier: 'email' }), el('XCUIElementTypeSecureTextField', 'Password', 100, 160, { value: 'hunter2hunter2' }), el('XCUIElementTypeButton', 'Sign in', 100, 200)],
  ),
};

createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n');
  if (m.method === 'initialize') return reply({ protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'fake', version: '1' } });
  if (m.method === 'tools/call') {
    log({ tool: m.params.name, args: m.params.arguments });
    if (m.params.name === 'mobile_take_screenshot') return reply({ content: [{ type: 'image', data: png, mimeType: 'image/png' }] });
    const f = tools[m.params.name];
    if (!f) return reply({ isError: true, content: [{ type: 'text', text: \`unknown tool \${m.params.name}\` }] });
    return reply({ content: [{ type: 'text', text: f(m.params.arguments) }] });
  }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { message: 'unsupported' } }) + '\\n');
});
`;

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'kaas-qa-mobile-'));
  const bin = join(dir, 'mobile-mcp');
  writeFileSync(bin, FAKE);
  chmodSync(bin, 0o755);
  const log = join(dir, 'calls.jsonl');
  process.env['FAKE_MCP_LOG'] = log;
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { tool: string; args: Record<string, unknown> }) : []);
  return { dir, bin, calls };
}

test('parseElements reads the JSON array out of the tool text', () => {
  assert.deepEqual(parseElements('Found these elements on screen: [{"type":"a"}]'), [{ type: 'a' }]);
  assert.deepEqual(parseElements('nothing here'), []);
});

test('the driver snapshots, taps, types and records stable locators', async () => {
  const { bin, calls } = setup();
  const d = await launchMobileDriver(bin, { device: 'emu-1', app: 'a.apk', appId: 'com.x' });
  try {
    const snap = await d.snapshot();
    assert.equal(snap.url, 'mobile://com.x');
    assert.deepEqual(snap.elements.map((e) => [e.role, e.name]), [['textbox', 'Email'], ['textbox', 'Password'], ['button', 'Sign in']]);
    assert.ok(!JSON.stringify(snap).includes('hunter2'), 'a secure value never reaches the snapshot');
    const filled = await d.perform({ action: 'fill', ref: 'e1', value: 'a@b.co' });
    assert.deepEqual(filled, { action: 'fill', locator: { kind: 'testid', id: 'email' }, value: 'a@b.co' });
    assert.deepEqual(await d.perform({ action: 'click', ref: 'e3' }), { action: 'click', locator: { kind: 'role', role: 'button', name: 'Sign in' } });
    await assert.rejects(() => d.perform({ action: 'expect_url', contains: '/x' }), /no URL/);
    const cap = await d.capture();
    assert.ok(cap.screenshot.length > 0);
    assert.ok(!cap.dom.includes('hunter2'));
  } finally {
    await d.close();
  }
  const names = calls().map((c) => c.tool);
  assert.deepEqual(names.slice(0, 2), ['mobile_install_app', 'mobile_launch_app']);
  assert.ok(calls().every((c) => c.args['device'] === 'emu-1'));
  assert.ok(calls().some((c) => c.tool === 'mobile_type_keys' && c.args['text'] === 'a@b.co'));
  assert.ok(calls().some((c) => c.tool === 'mobile_click_on_screen_at_coordinates' && c.args['x'] === 150 && c.args['y'] === 220));
});

test('replay finds an element by locator and raises LocatorError when none matches', async () => {
  const { bin } = setup();
  const d = await launchMobileDriver(bin, { device: 'emu-1' });
  try {
    await d.replay({ action: 'click', locator: { kind: 'role', role: 'button', name: 'Sign in' } });
    await assert.rejects(() => d.replay({ action: 'click', locator: { kind: 'role', role: 'button', name: 'Gone' } }), LocatorError);
  } finally {
    await d.close();
  }
});

/** Replies in order: this stands in for the recorded model, whose prompts hold per-run snapshots. */
const scripted = (replies: string[]): ModelClient => ({
  id: 'recorded',
  async complete() {
    const text = replies.shift();
    if (text === undefined) throw new Error('scripted model: out of replies');
    return { text };
  },
});

const QA = ['# Sign in', '', '## Steps', '', '- Tap Sign in', '', '## Expect', '', '- Welcome back is shown', ''].join('\n');

test('a run writes run.v1 with mode mobile, evidence and no finding when the test passes', async () => {
  const { dir, bin } = setup();
  process.env['KAAS_QA_MOBILE_MCP_BIN'] = bin;
  mkdirSync(join(dir, 'qa'));
  writeFileSync(join(dir, 'qa', 'sign-in.qa.md'), QA);
  const model = scripted([
    '{"action":"click","ref":"e3"}', '{"action":"done"}',
    '{"action":"expect_visible","ref":"e1"}', '{"action":"done"}',
  ]);
  const r = await runMobile({ cwd: dir, paths: ['qa'], device: 'emu-1', appId: 'com.x', model });
  assert.equal(r.run.mode, 'mobile');
  assert.deepEqual(r.run.cases.map((c) => c.status), ['passed']);
  assert.deepEqual(validate('run.v1', r.run), []);
  assert.deepEqual(r.findings, []);
  const stored = JSON.parse(readFileSync(join(dir, '.kaas-qa', 'runs', `${r.run.id}.json`), 'utf8'));
  assert.equal(stored.mode, 'mobile');
  assert.ok(existsSync(join(dir, r.run.cases[0]!.evidence_ref as string)));
});

test('a failing test yields a finding.v1 in mode mobile', async () => {
  const { dir, bin } = setup();
  process.env['KAAS_QA_MOBILE_MCP_BIN'] = bin;
  mkdirSync(join(dir, 'qa'));
  writeFileSync(join(dir, 'qa', 'sign-in.qa.md'), QA);
  // Never taps Sign in, so the expectation cannot hold.
  const model = scripted(Array(40).fill('{"action":"expect_visible","ref":"e9"}'));
  const r = await runMobile({ cwd: dir, paths: ['qa'], device: 'emu-1', model });
  assert.equal(r.run.cases[0]!.status, 'failed');
  assert.ok(r.blocking.length > 0);
  const found = readFindings(dir, r.run.id);
  assert.equal(found.length, 1);
  assert.equal(found[0]!.mode, 'mobile');
  assert.equal(found[0]!.kind, 'test-failed');
});

test('the command parses its arguments and prints usage', async () => {
  assert.ok('error' in parseMobileArgs([]));
  assert.ok('error' in parseMobileArgs(['qa']));
  assert.deepEqual(parseMobileArgs(['qa', '--device', 'd', '--app-id', 'p']), { paths: ['qa'], device: 'd', appId: 'p' });
  assert.ok('error' in parseMobileArgs(['qa', '--device', 'd', '--cache', 'bogus']));
  const out: string[] = [];
  const code = await mobile.run({ argv: [], cwd: '.', out: (l) => out.push(l), err: (l) => out.push(l) });
  assert.equal(code, 2);
  assert.match(out.join('\n'), /usage: kaas-qa mobile/);
});

test('a missing mobile-mcp says how to install it', async () => {
  const { dir } = setup();
  delete process.env['KAAS_QA_MOBILE_MCP_BIN'];
  const saved = process.env['PATH'];
  process.env['PATH'] = '';
  mkdirSync(join(dir, 'qa'));
  writeFileSync(join(dir, 'qa', 'sign-in.qa.md'), QA);
  try {
    await assert.rejects(() => runMobile({ cwd: dir, paths: ['qa'], device: 'd', model: scripted([]) }), /mobile-mcp is not installed/);
  } finally {
    process.env['PATH'] = saved;
  }
});

void MobileDriver;
