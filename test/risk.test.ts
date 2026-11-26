// Coverage risk ranks features by recent change and missing tests.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { KnowledgeV1 } from '../src/contracts/knowledge.v1.ts';
import type { TestV1 } from '../src/contracts/test.v1.ts';
import { parseGitLog, rankRisk, renderTodo } from '../src/coverage/risk.ts';

const knowledge: KnowledgeV1 = {
  schema: 'knowledge.v1',
  app: 'demo',
  generated_at: '2026-01-01T00:00:00Z',
  routes: [
    { id: 'r1', path: '/checkout' },
    { id: 'r2', path: '/profile' },
  ],
  features: [
    { id: 'checkout', name: 'Checkout', routes: ['r1'] },
    { id: 'profile', name: 'Profile', routes: ['r2'] },
  ],
  logins: [],
  edges: [],
};
const covering: TestV1 = {
  schema: 'test.v1', id: 'p', title: 'p', flow: 'profile', source: 'tests/p.md',
  preconditions: [], steps: [], expectations: [], tags: [], data_refs: [],
};

test('a changed flow with no tests ranks first and the todo says to write a test', () => {
  const commits = parseGitLog('@@a1\nsrc/checkout/cart.ts\nREADME.md\n\n@@b2\nsrc/checkout/pay.ts\n\n@@c3\nsrc/profile/form.ts\n');
  assert.equal(commits.length, 3);
  const ranked = rankRisk(knowledge, [covering], commits);
  assert.deepEqual(ranked.map((r) => [r.feature, r.commits, r.tests]), [['checkout', 2, 0], ['profile', 1, 1]]);
  assert.match(renderTodo(ranked), /^- \[ \] Write a test for Checkout \(checkout\): 2 recent commits, 0 tests/m);
});
