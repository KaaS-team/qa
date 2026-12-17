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

// A12: outcome and risk on the verdict.
import { buildVerdict, computeOutcome, computeRisk } from '../src/pr/index.ts';

const prRef = { repo: 'acme/shop', number: 7, head_sha: 'a1b2c3d', base_sha: '9f8e7d6' };
const t = (id: string, flow: string): TestV1 => ({ ...covering, id, flow, title: id });
const runWith = (cases: Array<[string, 'passed' | 'failed' | 'error']>) => ({
  schema: 'run.v1' as const, id: 'r1', trigger: 'pr' as const, target_url: 'https://p.example', commit: 'a1b2c3d',
  cache_mode: 'replay' as const, started_at: '2026-12-17T10:00:00Z', cases: cases.map(([test_id, status]) => ({ test_id, status })),
});

test('outcome: pass, partial, bug and nothing tested', () => {
  const tests = [t('checkout-a', 'checkout'), t('checkout-b', 'checkout')];
  const go = (cases: Array<[string, 'passed' | 'failed' | 'error']>) =>
    buildVerdict({ pr: prRef, runId: 'r1', files: ['src/checkout/cart.ts'], tests, knowledge, run: cases.length ? runWith(cases) : undefined }).verdict.outcome;
  assert.equal(go([['checkout-a', 'passed'], ['checkout-b', 'passed']]), 'fully-verified');
  assert.equal(go([['checkout-a', 'passed']]), 'partially-verified');
  assert.equal(go([['checkout-a', 'passed'], ['checkout-b', 'failed']]), 'bugs-found');
  assert.equal(go([]), 'cant-verify');
  assert.equal(computeOutcome('skipped', []), 'cant-verify');
});

test('risk: docs low, sensitive path high, no knowledge unknown, small change low', () => {
  assert.equal(computeRisk(['README.md'], undefined, 0), 'low');
  assert.equal(computeRisk(['src/auth/session.ts'], knowledge, 1), 'high');
  assert.equal(computeRisk(Array.from({ length: 20 }, (_, i) => `src/m${i}.ts`), knowledge, 1), 'high');
  assert.equal(computeRisk(['src/widget.ts'], undefined, 0), 'unknown');
  assert.equal(computeRisk(['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts', 'src/e.ts', 'src/f.ts', 'src/g.ts', 'src/h.ts'], knowledge, 1), 'medium');
  assert.equal(computeRisk(['src/profile/form.ts'], knowledge, 1), 'low');
});
