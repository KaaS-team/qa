import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { configuredModelClient } from '../src/runner/model-configured.ts';

const requests: { auth?: string; model: string }[] = [];
const server: Server = createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => (raw += d));
  req.on('end', () => {
    const body = JSON.parse(raw);
    requests.push({ auth: req.headers.authorization, model: body.model });
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: `from ${body.model}` } }], usage: { prompt_tokens: 1000, completion_tokens: 500 } }));
  });
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
after(() => server.close());

function setup(extra: object = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'gw-'));
  writeFileSync(join(dir, 'key.txt'), 'sk-test\n');
  const client = configuredModelClient({ provider: 'gateway', baseUrl, model: 'default/m', apiKeyFile: 'key.txt', ...extra }, dir);
  return { dir, client: client as { complete(r: { prompt: string; step?: string }): Promise<{ text: string }> } };
}

test('gateway sends the key from the file and returns the text', async () => {
  requests.length = 0;
  const { client } = setup();
  assert.equal((await client.complete({ prompt: 'hi' })).text, 'from default/m');
  assert.equal(requests[0]?.auth, 'Bearer sk-test');
});

test('two step kinds reach two different model ids from config alone', async () => {
  requests.length = 0;
  const { client } = setup({ routes: { plan: 'big/model', act: 'small/model' } });
  assert.equal((await client.complete({ prompt: 'p', step: 'plan' })).text, 'from big/model');
  assert.equal((await client.complete({ prompt: 'a', step: 'act' })).text, 'from small/model');
  assert.equal((await client.complete({ prompt: 'j', step: 'judge' })).text, 'from default/m');
  assert.deepEqual(requests.map((r) => r.model), ['big/model', 'small/model', 'default/m']);
});

test('a call over the cap is refused and makes no HTTP request', async () => {
  requests.length = 0;
  const prices = { 'default/m': { inputPerMTok: 1000, outputPerMTok: 1000 } };
  const { dir, client } = setup({ budgetUsd: 1, prices });
  await client.complete({ prompt: 'one' }); // costs $1.50, over the $1 cap
  assert.equal(requests.length, 1);
  await assert.rejects(client.complete({ prompt: 'two' }), /spend cap for gateway is reached/);
  assert.equal(requests.length, 1);
  const lines = readFileSync(join(dir, '.kaas-qa', 'spend.jsonl'), 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  const e = JSON.parse(lines[0] ?? '{}');
  assert.deepEqual([e.provider, e.model, e.inputTokens, e.outputTokens, e.costUsd], ['gateway', 'default/m', 1000, 500, 1.5]);
});

test('a budget without a price is refused before any request', async () => {
  requests.length = 0;
  const { client } = setup({ budgetUsd: 5 });
  await assert.rejects(client.complete({ prompt: 'x' }), /no price/);
  assert.equal(requests.length, 0);
});

test('gateway config errors are plain', () => {
  assert.throws(() => configuredModelClient({ provider: 'gateway', model: 'm', apiKeyFile: 'k' }, tmpdir()), /baseUrl/);
});
