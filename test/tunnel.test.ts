// Tunnel and runner: a request crosses the relay to a local app, and a job result leaves redacted.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { connectTunnel, createRelay } from '../src/tunnel/index.ts';
import { parseJob, pollOnce, runJob } from '../src/tunnel/index.ts';

const listen = (s: ReturnType<typeof createServer>) => new Promise<number>((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)));

test('a runner request reaches the local app through the relay, over an outbound connection', async () => {
  const app = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => res.writeHead(201, { 'x-app': 'yes' }).end(`${req.method} ${req.url} ${Buffer.concat(chunks)}`));
  });
  const relay = createRelay({ token: 'secret-token' });
  const [appPort, relayPort] = [await listen(app), await listen(relay)];
  const t = await connectTunnel({ relay: `ws://127.0.0.1:${relayPort}`, token: 'secret-token', port: appPort });
  try {
    const r = await fetch(`${t.url}/hello?x=1`, { method: 'POST', body: 'ping', headers: { authorization: 'Bearer secret-token' } });
    assert.equal(r.status, 201);
    assert.equal(r.headers.get('x-app'), 'yes');
    assert.equal(await r.text(), 'POST /hello?x=1 ping');
    assert.equal((await fetch(`${t.url}/hello`)).status, 401);
    await assert.rejects(connectTunnel({ relay: `ws://127.0.0.1:${relayPort}`, token: 'wrong', port: appPort }));
  } finally {
    t.close();
    relay.closeAllConnections();
    relay.close();
    app.close();
  }
});

test('a request to a closed tunnel gets 502', async () => {
  const relay = createRelay({ token: 't' });
  const port = await listen(relay);
  try {
    assert.equal((await fetch(`http://127.0.0.1:${port}/t/abc123`, { headers: { authorization: 'Bearer t' } })).status, 502);
  } finally {
    relay.close();
  }
});

test('runner sends a redacted result and nothing else', async () => {
  const sent: unknown[] = [];
  const r = await runJob(parseJob({ id: 'j-1', command: 'run', args: ['--x'] }), {
    execute: async (_c, _a, out) => {
      out('login as jane@example.com card 4242 4242 4242 4242');
      return 3;
    },
    send: async (res) => void sent.push(res),
    now: () => new Date('2026-01-01T00:00:00Z'),
  });
  assert.equal(r.exit_code, 3);
  assert.equal(JSON.stringify(sent).includes('jane@example.com'), false);
  assert.equal(JSON.stringify(sent).includes('4242'), false);
  assert.equal(sent.length, 1);
});

test('jobs are validated and polling needs https', async () => {
  assert.throws(() => parseJob({ id: 'a', command: 'tunnel', args: [] }), /command must be/);
  assert.throws(() => parseJob({ id: '../x', command: 'run', args: [] }), /id/);
  await assert.rejects(pollOnce('http://example.com/jobs', ''), /https/);
  const ctl = createServer((_q, s) => s.writeHead(204).end());
  const port = await listen(ctl);
  try {
    assert.equal(await pollOnce(`http://127.0.0.1:${port}/`, ''), undefined);
  } finally {
    ctl.close();
  }
});
