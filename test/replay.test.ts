// Replay cache: strict mode makes zero model calls, misses fail closed, files are diff-friendly.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CacheMissError, ReplayCache } from '../src/replay/index.ts';
import { RecordedModelClient } from './fakes/recorded-model.ts';

const dir = () => mkdtempSync(join(tmpdir(), 'kaas-cache-'));
const key = (step: number, snapshot = '<button>Buy</button>') => ({ testId: 'checkout-guest', step, snapshot });
const ask = (prompt: string) => ({ prompt });

test('second run in strict mode makes 0 model calls and passes', async () => {
  const cacheDir = dir();
  const model = new RecordedModelClient({ one: 'click buy', two: 'type email' });

  const first = new ReplayCache({ mode: 'live', model, dir: cacheDir });
  await first.decide(key(0), ask('one'));
  await first.decide(key(1), ask('two'));
  assert.equal(first.modelCalls, 2);

  const callsBefore = model.calls.length;
  const second = new ReplayCache({ mode: 'strict', model, dir: cacheDir });
  const a = await second.decide(key(0), ask('one'));
  const b = await second.decide(key(1), ask('two'));
  assert.deepEqual([a, b], [{ text: 'click buy', hit: true }, { text: 'type email', hit: true }]);
  assert.equal(second.modelCalls, 0);
  assert.equal(model.calls.length, callsBefore);
});

test('strict mode fails on a miss and never calls the model', async () => {
  const model = new RecordedModelClient({ one: 'x' });
  const cache = new ReplayCache({ mode: 'strict', model, dir: dir() });
  await assert.rejects(cache.decide(key(0), ask('one')), CacheMissError);
  assert.equal(model.calls.length, 0);
});

test('a changed snapshot is a miss in strict mode', async () => {
  const cacheDir = dir();
  const model = new RecordedModelClient({ one: 'x' });
  await new ReplayCache({ mode: 'live', model, dir: cacheDir }).decide(key(0), ask('one'));
  const strict = new ReplayCache({ mode: 'strict', model, dir: cacheDir });
  await assert.rejects(strict.decide(key(0, '<button>Pay</button>'), ask('one')), CacheMissError);
});

test('replay mode uses the cache and calls the model on a miss, then writes it', async () => {
  const cacheDir = dir();
  const model = new RecordedModelClient({ one: 'x', two: 'y' });
  await new ReplayCache({ mode: 'live', model, dir: cacheDir }).decide(key(0), ask('one'));
  const replay = new ReplayCache({ mode: 'replay', model, dir: cacheDir });
  assert.equal((await replay.decide(key(0), ask('one'))).hit, true);
  assert.equal((await replay.decide(key(1), ask('two'))).hit, false);
  assert.equal(replay.modelCalls, 1);
  const strict = new ReplayCache({ mode: 'strict', model, dir: cacheDir });
  assert.equal((await strict.decide(key(1), ask('two'))).text, 'y');
});

test('live mode always calls the model', async () => {
  const cacheDir = dir();
  const model = new RecordedModelClient({ one: 'x' });
  const live = new ReplayCache({ mode: 'live', model, dir: cacheDir });
  await live.decide(key(0), ask('one'));
  await live.decide(key(0), ask('one'));
  assert.equal(live.modelCalls, 2);
});

test('cache file is small, sorted, one file per test, and keeps no snapshot text', async () => {
  const cacheDir = dir();
  const model = new RecordedModelClient({ one: 'x', two: 'y' });
  const live = new ReplayCache({ mode: 'live', model, dir: cacheDir });
  await live.decide(key(1), ask('two'));
  await live.decide(key(0), ask('one'));
  assert.deepEqual(readdirSync(cacheDir), ['checkout-guest.json']);
  const text = readFileSync(join(cacheDir, 'checkout-guest.json'), 'utf8');
  assert.ok(text.endsWith('}\n'));
  assert.ok(!text.includes('button'));
  const file = JSON.parse(text);
  assert.deepEqual(file.entries.map((e: { step: number }) => e.step), [0, 1]);
});
