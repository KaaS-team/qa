// Every schema has valid and invalid fixtures, valid ones pass, invalid ones fail,
// the list in SCHEMA_NAMES matches schemas/, and the generated types are current.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { SCHEMA_NAMES, validate, type SchemaName } from '../src/contracts/index.ts';
import { generate, schemaFiles } from '../scripts/gen-contracts.ts';

const root = new URL('..', import.meta.url).pathname;
const fixtures = (name: string) => readdirSync(join(root, 'schemas', 'fixtures', name.replace(/\.v\d+$/, '')));
const load = (name: string, file: string): unknown =>
  JSON.parse(readFileSync(join(root, 'schemas', 'fixtures', name.replace(/\.v\d+$/, ''), file), 'utf8'));

test('SCHEMA_NAMES lists exactly the schemas on disk', () => {
  assert.deepEqual([...SCHEMA_NAMES].sort(), schemaFiles().map((f) => f.replace(/\.json$/, '')));
});

for (const name of SCHEMA_NAMES) {
  test(`${name}: has at least one valid and one invalid fixture`, () => {
    const files = fixtures(name);
    assert.ok(files.some((f) => f.startsWith('valid-')), 'no valid- fixture');
    assert.ok(files.some((f) => f.startsWith('invalid-')), 'no invalid- fixture');
    assert.ok(files.every((f) => /^(valid|invalid)-[a-z0-9-]+\.json$/.test(f)), 'fixture name not valid-* or invalid-*');
  });

  for (const file of fixtures(name)) {
    test(`${name}: ${file}`, () => {
      const errors = validate(name as SchemaName, load(name, file));
      if (file.startsWith('valid-')) assert.deepEqual(errors, []);
      else assert.notEqual(errors.length, 0, 'invalid fixture was accepted');
    });
  }

  test(`${name}: generated types are current`, () => {
    const current = readFileSync(join(root, 'src', 'contracts', `${name}.ts`), 'utf8');
    assert.equal(current, generate(`${name}.json`), 'run npm run contracts');
  });
}
