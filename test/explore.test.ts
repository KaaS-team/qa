// explore: crawl a multi-page fixture app into knowledge.v1 that matches a golden file.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { validate } from '../src/contracts/index.ts';
import explorecmd from '../src/cli/commands/explore.ts';
import { explore, parseNaming, routePattern } from '../src/explore/index.ts';
import { RecordedModelClient } from './fakes/recorded-model.ts';
import { startApp } from './fixtures/explore-app/server.ts';

const golden = new URL('./fixtures/explore-app/golden-knowledge.json', import.meta.url);
const now = () => new Date('2026-11-26T19:00:00Z');
const tmp = () => mkdtempSync(join(tmpdir(), 'kaas-explore-'));

test('route patterns collapse numeric and uuid segments', () => {
  assert.equal(routePattern('/products/12'), '/products/:id');
  assert.equal(routePattern('/u/123e4567-e89b-12d3-a456-426614174000/edit'), '/u/:id/edit');
  assert.equal(routePattern('/about/'), '/about');
  assert.equal(routePattern('/'), '/');
});

test('crawl of the fixture app matches the golden knowledge graph', async () => {
  const { server, url } = await startApp();
  try {
    const cwd = tmp();
    const r = await explore({ url, login: 'admin', cwd, now });
    const knowledge = { ...r.knowledge, app: 'fixture-app' };
    assert.deepEqual(validate('knowledge.v1', knowledge), []);
    if (process.env.UPDATE_GOLDEN === '1') writeFileSync(golden, `${JSON.stringify(knowledge, null, 2)}\n`);
    assert.deepEqual(knowledge, JSON.parse(readFileSync(golden, 'utf8')));
    assert.ok(existsSync(join(cwd, '.kaas-qa', 'knowledge', 'knowledge.json')));
    const draft = readFileSync(join(cwd, '.kaas-qa', 'tests', 'sign-in-login.draft.qa.md'), 'utf8');
    assert.match(draft, /status: draft/);
  } finally {
    server.close();
  }
});

test('the page budget stops the crawl and says so', async () => {
  const { server, url } = await startApp();
  try {
    const r = await explore({ url, budget: 2, cwd: tmp(), now });
    assert.equal(r.knowledge.routes.length, 2);
    assert.equal(r.truncated, true);
    const ids = new Set(r.knowledge.routes.map((x) => x.id));
    assert.ok(r.knowledge.edges.every((e) => ids.has(e.from) && ids.has(e.to)));
  } finally {
    server.close();
  }
});

test('a model names features and flows from a recording; bad output falls back to code', async () => {
  const { server, url } = await startApp();
  try {
    const plain = await explore({ url, cwd: tmp(), now });
    const spy = new RecordedModelClient({});
    await explore({ url, cwd: tmp(), now, model: spy });
    assert.equal(spy.calls.length, 1, 'model is asked once');
    const recorded = new RecordedModelClient({
      [spy.calls[0]!.prompt]: JSON.stringify({
        features: [{ id: 'contact-us', name: 'Contact us', routes: ['contact'] }],
        flows: [{ id: 'send-message', title: 'Send a message', routes: ['contact'], steps: ['Open Contact', 'Click Send message'], expectations: ['A thanks note shows'] }],
      }),
    });
    const named = await explore({ url, cwd: tmp(), now, model: recorded });
    assert.deepEqual(named.knowledge.features, [{ id: 'contact-us', name: 'Contact us', routes: ['contact'] }]);
    assert.deepEqual(named.drafts.map((d) => d.id), ['send-message']);
    // The empty recording throws on the first run; explore kept the code-made names.
    assert.ok(plain.knowledge.features.length > 0);
    const spyRun = await explore({ url, cwd: tmp(), now, model: new RecordedModelClient({}) });
    assert.deepEqual(spyRun.knowledge.features, plain.knowledge.features);
  } finally {
    server.close();
  }
});

test('model output that names an unknown route is rejected', () => {
  const ids = new Set(['home']);
  assert.equal(parseNaming('{"features":[{"id":"a","name":"A","routes":["nope"]}],"flows":[]}', ids), null);
  assert.equal(parseNaming('not json', ids), null);
  assert.ok(parseNaming('{"features":[{"id":"a","name":"A","routes":["home"]}],"flows":[]}', ids));
});

test('the command rejects bad input and explores a live app', async () => {
  const errs: string[] = [];
  const outs: string[] = [];
  const base = { cwd: tmp(), out: (l: string) => outs.push(l), err: (l: string) => errs.push(l) };
  assert.equal(await explorecmd.run({ ...base, argv: [] }), 1);
  assert.equal(await explorecmd.run({ ...base, argv: ['--url', 'nope'] }), 1);
  assert.equal(await explorecmd.run({ ...base, argv: ['--url', 'http://x.test', '--budget', '0'] }), 1);
  const { server, url } = await startApp();
  try {
    assert.equal(await explorecmd.run({ ...base, argv: ['--url', url, '--budget', '3'] }), 0);
    assert.match(outs.join('\n'), /Explored 3 routes/);
  } finally {
    server.close();
  }
  assert.equal(await explorecmd.run({ ...base, argv: ['--url', 'http://127.0.0.1:1'] }), 1);
  assert.ok(errs.every((e) => !/127\.0\.0\.1|at .*\.ts/.test(e) || e.startsWith('usage')), 'no host or stack in messages');
});
