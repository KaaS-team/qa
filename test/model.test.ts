// Model access rule: no code or test reads provider env vars, and the recorded fake fails closed.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { RecordedModelClient } from './fakes/recorded-model.ts';

const root = new URL('..', import.meta.url).pathname;
const banned = ['ANTHROPIC', '_'].join('');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|js|mjs|json|ya?ml)$/.test(f) ? [p] : [];
  });
}

test(`no source, test or script mentions ${banned}* env vars`, () => {
  const hits = ['src', 'test', 'scripts', 'packs', '.github']
    .flatMap((d) => walk(join(root, d)))
    .filter((p) => readFileSync(p, 'utf8').includes(banned))
    .map((p) => relative(root, p));
  assert.deepEqual(hits, []);
});

test('RecordedModelClient answers recorded prompts and rejects the rest', async () => {
  const model = new RecordedModelClient({ 'click login': 'getByRole("button", { name: "Log in" })' });
  assert.equal((await model.complete({ prompt: 'click login' })).text, 'getByRole("button", { name: "Log in" })');
  await assert.rejects(model.complete({ prompt: 'unrecorded' }), /no recording/);
  assert.equal(model.calls.length, 2);
});
