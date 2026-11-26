// API tests from OpenAPI, run against a fixture server.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { apiFindings, generateApiCases, runApiCases } from '../../src/coverage/index.ts';

const doc = {
  openapi: '3.0.3',
  servers: [{ url: '/v1' }],
  paths: {
    '/items/{id}': { get: { operationId: 'getItem', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }], responses: { '200': { content: { 'application/json': { schema: { $ref: '#/components/schemas/Item' } } } } } } },
    '/items': { post: { operationId: 'createItem', requestBody: { content: { 'application/json': { schema: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } } } } }, responses: { '201': { content: { 'application/json': { schema: { $ref: '#/components/schemas/Item' } } } } } } },
  },
  components: { schemas: { Item: { type: 'object', required: ['id', 'name'], properties: { id: { type: 'integer' }, name: { type: 'string' } } } } },
};

async function serve(item: unknown): Promise<{ url: string; close(): void }> {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.method === 'POST') {
        const ok = (() => { try { return typeof JSON.parse(body)?.name === 'string'; } catch { return false; } })();
        res.statusCode = ok ? 201 : 422;
      }
      res.end(JSON.stringify(item));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}

test('cases: one happy path per operation, a bad body where there is a body', () => {
  const cases = generateApiCases(doc);
  assert.deepEqual(cases.map((c) => c.id), ['getItem#happy', 'createItem#happy', 'createItem#bad-body']);
  assert.equal(cases[0]?.url, '/v1/items/1');
  assert.deepEqual(cases[1]?.body, { name: 'a' });
  assert.deepEqual(cases[1]?.expectStatus, [201]);
});

test('a conforming server passes every case', async () => {
  const s = await serve({ id: 1, name: 'x' });
  try {
    const results = await runApiCases(generateApiCases(doc), s.url);
    assert.deepEqual(results.map((r) => r.ok), [true, true, true]);
  } finally {
    s.close();
  }
});

test('a response that breaks the schema fails with the path', async () => {
  const s = await serve({ id: 'one' });
  try {
    const results = await runApiCases(generateApiCases(doc), s.url);
    const bad = results.find((r) => r.id === 'getItem#happy');
    assert.equal(bad?.ok, false);
    assert.match(bad?.problems.join(' ') ?? '', /\/id must be integer/);
    assert.match(apiFindings(results)[0]?.message ?? '', /getItem#happy/);
  } finally {
    s.close();
  }
});

test('Swagger 2 is refused with a clear message', () => {
  assert.throws(() => generateApiCases({ swagger: '2.0' }), /OpenAPI 3/);
});
