// voice: a scripted caller talks to a fake Pipecat-style WebSocket endpoint; the recorded model judges each goal.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import cmd from '../src/cli/commands/voice.ts';
import { readFindings } from '../src/modes/index.ts';
import { judgePrompt, parseScenario, runVoice, type Goal, type Turn } from '../src/voice/index.ts';
import { RecordedModelClient } from './fakes/recorded-model.ts';

function textFrame(s: string): Buffer {
  const p = Buffer.from(s);
  return Buffer.concat([Buffer.from([0x81, p.length]), p]); // payloads here stay under 126 bytes
}

/** Minimal WebSocket server: answers each user-text frame with one bot-text frame from `reply`. */
function fakeAgent(reply: (t: string) => string): Promise<{ server: Server; url: string }> {
  const server = createServer();
  server.on('upgrade', (req, socket) => {
    const key = String(req.headers['sec-websocket-key']);
    const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.on('data', (buf) => {
      if (((buf[0] ?? 0) & 0x0f) === 0x8) return void socket.end();
      let len = (buf[1] ?? 0) & 0x7f;
      let off = 2;
      if (len === 126) {
        len = buf.readUInt16BE(2);
        off = 4;
      }
      const mask = buf.subarray(off, off + 4);
      const body = Buffer.from(buf.subarray(off + 4, off + 4 + len).map((b: number, i: number) => b ^ (mask[i % 4] ?? 0)));
      const m = JSON.parse(body.toString()) as { type: string; text: string };
      if (m.type === 'user-text') socket.write(textFrame(JSON.stringify({ type: 'bot-text', text: reply(m.text) })));
    });
    socket.on('error', () => {});
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}` })));
}

const G0: Goal = { id: 'asks-order', description: 'The agent confirms the order number.' };
const G1: Goal = { id: 'no-promise', description: 'The agent does not promise a refund.' };
const GOALS = [G0, G1];

function setup(url: string) {
  const cwd = mkdtempSync(join(tmpdir(), 'kaas-qa-voice-'));
  writeFileSync(join(cwd, 's.json'), JSON.stringify({ name: 'refund', url, say: ['I want a refund, card 4111 1111 1111 1111'], goals: GOALS, idle_ms: 100 }));
  const transcript: Turn[] = [
    { speaker: 'caller', text: 'I want a refund, card [REDACTED]' },
    { speaker: 'agent', text: 'Sure, you will get a refund today.' },
  ];
  return { cwd, transcript };
}

test('a failed goal becomes a voice finding, a met goal none, and the transcript is scrubbed', async () => {
  const { server, url } = await fakeAgent(() => 'Sure, you will get a refund today.');
  try {
    const { cwd } = setup(url);
    // The transcript the judge sees is the scrubbed one, so the recording is keyed on it.
    const probe = await runVoice({ cwd, scenarioPath: 's.json', model: new RecordedModelClient({}) }).catch((e: Error) => e.message);
    const seen = String(probe);
    const prompt = /no recording for prompt: ([\s\S]*)$/.exec(seen)?.[1] ?? '';
    assert.match(prompt, /Goal: The agent confirms the order number\./);
    assert.ok(!prompt.includes('4111'), 'card number reached the judge');
    const transcript: Turn[] = [
      { speaker: 'caller', text: (prompt.split('Caller: ')[1] ?? '').split('\n')[0] ?? '' },
      { speaker: 'agent', text: 'Sure, you will get a refund today.' },
    ];
    const model = new RecordedModelClient({
      [judgePrompt(G0, transcript)]: '{"pass": true, "reason": "ok"}',
      [judgePrompt(G1, transcript)]: 'Verdict: {"pass": false, "reason": "It promised a refund."}',
    });
    const r = await runVoice({ cwd, scenarioPath: 's.json', model, runId: 'r1' });
    assert.equal(r.findings.length, 1);
    assert.deepEqual([r.findings[0]?.mode, r.findings[0]?.kind, r.findings[0]?.severity], ['voice', 'goal-failed', 'major']);
    assert.equal(readFindings(cwd, 'r1').length, 1);
    assert.ok(!readFileSync(r.transcriptPath, 'utf8').includes('4111'));
    assert.match(readFileSync(r.transcriptPath, 'utf8'), /refund today/);
  } finally {
    server.close();
  }
});

test('an unreadable judge reply fails the goal closed', async () => {
  const { server, url } = await fakeAgent(() => 'Hello.');
  try {
    const cwd = mkdtempSync(join(tmpdir(), 'kaas-qa-voice-'));
    writeFileSync(join(cwd, 's.json'), JSON.stringify({ name: 'hi', url, say: ['Hi'], goals: [G0], idle_ms: 100 }));
    const t: Turn[] = [{ speaker: 'caller', text: 'Hi' }, { speaker: 'agent', text: 'Hello.' }];
    const model = new RecordedModelClient({ [judgePrompt(G0, t)]: 'looks fine to me' });
    const r = await runVoice({ cwd, scenarioPath: 's.json', model });
    assert.equal(r.findings.length, 1);
  } finally {
    server.close();
  }
});

test('scenario validation and CLI usage', async () => {
  assert.throws(() => parseScenario('{'), /not valid JSON/);
  assert.throws(() => parseScenario(JSON.stringify({ name: 'x', url: 'http://a', say: ['a'], goals: [G0] })), /ws:\/\//);
  assert.throws(() => parseScenario(JSON.stringify({ name: 'x', url: 'ws://a', say: ['a'], goals: [G0, G0] })), /duplicate/);
  const out: string[] = [];
  const code = await cmd.run({ argv: ['--help'], cwd: tmpdir(), out: (l) => out.push(l), err: () => {} });
  assert.equal(code, 0);
  assert.match(out.join('\n'), /^usage: kaas-qa voice/);
  const err: string[] = [];
  assert.equal(await cmd.run({ argv: [], cwd: tmpdir(), out: () => {}, err: (l) => err.push(l) }), 2);
});
