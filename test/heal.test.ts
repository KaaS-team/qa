// Healing builds a correct patch for a renamed button. The flaky ledger quarantines after N flips and releases.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { healLocator, healPrompt, type LocatorFailure } from '../src/heal/locator.ts';
import { blocksRun, isQuarantined, newLedger, recordOutcome, type Ledger } from '../src/heal/flaky.ts';
import { RecordedModelClient } from './fakes/recorded-model.ts';

const spec = [
  "import { test } from '@playwright/test';",
  "test('save profile', async ({ page }) => {",
  "  await page.goto('/profile');",
  "  await page.getByRole('button', { name: 'Save' }).click();",
  '});',
  '',
].join('\n');

const failure: LocatorFailure = {
  specPath: 'tests/save-profile.spec.ts',
  specSource: spec,
  step: 'Click Save',
  brokenLocator: "getByRole('button', { name: 'Save' })",
  snapshot: '- button "Save changes"',
  cachePath: '.kaas/cache/save-profile.json',
  cacheSource: JSON.stringify({ steps: [{ locator: "getByRole('button', { name: 'Save' })" }] }, null, 2),
};
const fixed = "getByRole('button', { name: 'Save changes' })";

test('a renamed button heals to a patch for the spec and the cache', async () => {
  const model = new RecordedModelClient({ [healPrompt(failure)]: JSON.stringify({ locator: fixed, reason: 'The button is now named Save changes.' }) });
  const patch = await healLocator(model, failure);
  assert.equal(patch.newLocator, fixed);
  assert.match(patch.specDiff, /^-  await page\.getByRole\('button', \{ name: 'Save' \}\)\.click\(\);$/m);
  assert.match(patch.specDiff, /^\+  await page\.getByRole\('button', \{ name: 'Save changes' \}\)\.click\(\);$/m);
  assert.ok(patch.cacheDiff?.includes('Save changes'));
  assert.match(patch.prBody, /Save changes/);
});

test('heal rejects a reply that is not a locator and a reply that changes nothing', async () => {
  const bad = new RecordedModelClient({ [healPrompt(failure)]: JSON.stringify({ locator: 'rm -rf /', reason: 'x' }) });
  await assert.rejects(healLocator(bad, failure), /not a locator/);
  const same = new RecordedModelClient({ [healPrompt(failure)]: JSON.stringify({ locator: failure.brokenLocator, reason: 'x' }) });
  await assert.rejects(healLocator(same, failure), /same locator/);
});

test('heal refuses when the broken locator is not in the spec exactly once', async () => {
  const model = new RecordedModelClient({});
  await assert.rejects(healLocator(model, { ...failure, brokenLocator: 'getByText(nope)' }), /found 0/);
});

test('the ledger quarantines after N flips and a quarantined failure does not block', () => {
  let l: Ledger = newLedger(3, 2);
  l = recordOutcome(l, 't', 'flip', '2026-01-01');
  l = recordOutcome(l, 't', 'flip', '2026-01-02');
  assert.equal(isQuarantined(l, 't'), false);
  assert.equal(blocksRun(l, 't', 'fail'), true);
  l = recordOutcome(l, 't', 'flip', '2026-01-03');
  assert.equal(isQuarantined(l, 't'), true);
  assert.equal(l.tests['t']?.quarantined_at, '2026-01-03');
  assert.equal(blocksRun(l, 't', 'fail'), false);
});

test('a quarantined test is released after clean runs, and a hard failure restarts the count', () => {
  let l: Ledger = newLedger(1, 2);
  l = recordOutcome(l, 't', 'flip', 'a');
  l = recordOutcome(l, 't', 'pass', 'b');
  l = recordOutcome(l, 't', 'fail', 'c');
  l = recordOutcome(l, 't', 'pass', 'd');
  assert.equal(isQuarantined(l, 't'), true);
  l = recordOutcome(l, 't', 'pass', 'e');
  assert.equal(isQuarantined(l, 't'), false);
  assert.equal(l.tests['t']?.flips, 0);
});
