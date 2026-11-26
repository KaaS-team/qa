// Guards the industry packs: every test parses, has data that resolves and an eval, and every eval passes on its fixture app.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveDataSet } from '../src/auth-data/index.ts';
import { PACK_NAMES, loadPack, packActions, runEval, startPackFixture, type PackName } from '../packs/index.ts';

const MIN_TESTS: Record<PackName, number> = { ecommerce: 12, saas: 8, fintech: 8 };

for (const name of PACK_NAMES) {
  const pack = loadPack(name);

  test(`${name} pack: tests are well formed and every test has an eval`, () => {
    assert.ok(pack.tests.length >= MIN_TESTS[name], `expected at least ${MIN_TESTS[name]} tests, found ${pack.tests.length}`);
    const ids = pack.tests.map((t) => t.id);
    assert.equal(new Set(ids).size, ids.length, 'test ids are unique');
    assert.deepEqual([...pack.evals.map((e) => e.test)].sort(), [...ids].sort(), 'tests and evals match one to one');
    for (const t of pack.tests) {
      assert.ok(t.source.startsWith(`packs/${name}/tests/`), `${t.id} source path`);
      assert.ok(t.tags.includes(name), `${t.id} is tagged ${name}`);
      for (const ref of t.data_refs) {
        const [set, key] = ref.split('.');
        assert.ok(resolveDataSet(pack.data, set ?? '')[key ?? ''] !== undefined, `${t.id}: data ref ${ref} resolves`);
      }
    }
  });

  for (const c of pack.evals) {
    test(`${name} pack: ${c.id} passes against the fixture app`, async () => {
      const fixture = await startPackFixture(name);
      try {
        const failures = await runEval(c, { baseUrl: fixture.url, data: pack.data, actions: await packActions(name) });
        assert.deepEqual(failures, []);
      } finally {
        await fixture.close();
      }
    });
  }
}

test('an eval that expects the wrong answer fails', async () => {
  const pack = loadPack('ecommerce');
  const fixture = await startPackFixture('ecommerce');
  try {
    const wrong = {
      id: 'wrong',
      test: 'cart-totals',
      goal: 'A deliberately wrong total.',
      steps: [
        { request: 'POST /api/carts', save: { cart: 'id' }, expect: { status: 201 } },
        { request: 'POST /api/carts/{{cart}}/items', body: { sku: 'MUG', qty: 1 } },
        { request: 'GET /api/carts/{{cart}}?region=US-CA', expect: { json: { price: { total: 1 } } } },
      ],
    };
    const failures = await runEval(wrong, { baseUrl: fixture.url, data: pack.data });
    assert.match(failures.join('\n'), /expected 1, got 1787/);
  } finally {
    await fixture.close();
  }
});
