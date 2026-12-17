import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { isTracing, traceIdFor, TracingModelClient } from '../src/observe/index.ts';
import { modelFromConfig, runTests } from '../src/runner/run.ts';
import { RecordedModelClient } from './fakes/recorded-model.ts';

async function fakeOtlp(): Promise<{ server: Server; url: string; bodies: string[]; auth: string[] }> {
  const bodies: string[] = [];
  const auth: string[] = [];
  const server = createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      bodies.push(b);
      auth.push(String(req.headers.authorization));
      res.end('{}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address() as { port: number };
  return { server, url: `http://127.0.0.1:${addr.port}`, bodies, auth };
}

const CARD = '4242 4242 4242 4242';

test('one span per call with run, test, step, model and latency', async () => {
  const f = await fakeOtlp();
  try {
    const m = new TracingModelClient(new RecordedModelClient({ hi: 'there' }), { host: f.url, publicKey: 'pk', secretKey: 'sk' });
    const traceId = m.setContext({ runId: 'run-1', testId: 't1' });
    assert.equal(traceId, traceIdFor('run-1'));
    assert.equal((await m.complete({ prompt: 'hi' })).text, 'there');
    assert.equal(f.bodies.length, 1);
    const span = JSON.parse(f.bodies[0]!).resourceSpans[0].scopeSpans[0].spans[0];
    assert.equal(span.traceId, traceId);
    const attrs = Object.fromEntries(span.attributes.map((a: { key: string; value: Record<string, string> }) => [a.key, Object.values(a.value)[0]]));
    assert.equal(attrs['kaas.run_id'], 'run-1');
    assert.equal(attrs['kaas.test_id'], 't1');
    assert.equal(attrs['kaas.step'], '0');
    assert.equal(attrs['gen_ai.request.model'], 'recorded');
    assert.ok('kaas.latency_ms' in attrs);
    assert.equal(f.auth[0], `Basic ${Buffer.from('pk:sk').toString('base64')}`);
  } finally {
    f.server.close();
  }
});

test('a card number in a prompt never reaches the exported body', async () => {
  const f = await fakeOtlp();
  try {
    const prompt = `pay with ${CARD} now`;
    const m = new TracingModelClient(new RecordedModelClient({ [prompt]: 'ok' }), { host: f.url, publicKey: 'pk', secretKey: 'sk' });
    m.setContext({ runId: 'run-2', testId: 't' });
    await m.complete({ prompt });
    assert.equal(f.bodies.length, 1);
    assert.ok(!f.bodies[0]!.includes('4242'));
    assert.ok(f.bodies[0]!.includes('REDACTED'));
  } finally {
    f.server.close();
  }
});

test('an unreachable Langfuse leaves the call, and so the run, green', async () => {
  const m = new TracingModelClient(new RecordedModelClient({ a: 'b' }), { host: 'http://127.0.0.1:1', publicKey: 'pk', secretKey: 'sk', timeoutMs: 500 });
  m.setContext({ runId: 'run-3' });
  assert.equal((await m.complete({ prompt: 'a' })).text, 'b');
  assert.equal(m.exportErrors.length, 1);
});

test('tracing is off unless configured, on when keys are readable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kaas-observe-'));
  writeFileSync(join(dir, 'kaas-qa.config.json'), '{}');
  assert.equal(isTracing(modelFromConfig(dir)), false);
  writeFileSync(join(dir, 'pk'), 'pk\n');
  writeFileSync(join(dir, 'sk'), 'sk\n');
  writeFileSync(join(dir, 'kaas-qa.config.json'), JSON.stringify({ observe: { langfuse: { host: 'http://x.test', publicKeyFile: 'pk', secretKeyFile: 'sk' } } }));
  assert.equal(isTracing(modelFromConfig(dir)), true);
  writeFileSync(join(dir, 'kaas-qa.config.json'), JSON.stringify({ observe: { langfuse: { host: 'http://x.test', publicKeyFile: 'missing', secretKeyFile: 'sk' } } }));
  assert.equal(isTracing(modelFromConfig(dir)), false);
});

test('runTests writes the trace id into run.v1', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kaas-observe-'));
  const m = new TracingModelClient(new RecordedModelClient({}), { host: 'http://127.0.0.1:1', publicKey: 'a', secretKey: 'b' });
  const { run } = await runTests([], { cwd: dir, baseUrl: 'http://x.test', model: m, launch: async () => { throw new Error('none'); }, runId: 'run-9' });
  assert.equal(run.trace_id, traceIdFor('run-9'));
});
