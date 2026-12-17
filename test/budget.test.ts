import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SpendLedger, costOf } from '../src/runner/budget.ts';

test('costOf prices tokens per million', () => {
  assert.equal(costOf({ inputPerMTok: 1, outputPerMTok: 5 }, 2_000_000, 1_000_000), 7);
});

test('ledger sums spend per provider and enforces the cap', () => {
  const l = new SpendLedger(mkdtempSync(join(tmpdir(), 'bud-')));
  assert.equal(l.spentUsd('gateway'), 0);
  l.record({ provider: 'gateway', model: 'm', inputTokens: 1, outputTokens: 1, costUsd: 0.4 });
  l.record({ provider: 'claude-api', model: 'm', inputTokens: 1, outputTokens: 1, costUsd: 9 });
  assert.equal(l.spentUsd('gateway'), 0.4);
  l.assertUnderCap('gateway', 0.5);
  l.assertUnderCap('gateway', undefined);
  assert.throws(() => l.assertUnderCap('gateway', 0.4), /spend cap for gateway is reached/);
});
