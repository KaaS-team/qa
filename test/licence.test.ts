import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

// The UI, enterprise controls and service playbook are proprietary; the engine is Apache-2.0.
const PROPRIETARY = ['web', 'src/ee', 'docs/service'];

test('every proprietary folder carries the KaaS licence and the README lists it', () => {
  const readme = readFileSync('README.md', 'utf8');
  for (const dir of PROPRIETARY) {
    const file = `${dir}/LICENSE`;
    assert.ok(existsSync(file), `${file} is missing`);
    assert.match(readFileSync(file, 'utf8'), /KaaS Proprietary License/, `${file} is not the KaaS licence`);
    assert.ok(readme.includes(`\`${dir}/\``), `README does not list ${dir}/`);
  }
});

test('the npm package ships no proprietary folder', () => {
  const files: string[] = JSON.parse(readFileSync('package.json', 'utf8')).files;
  for (const dir of PROPRIETARY) {
    assert.ok(!files.some((f) => f.startsWith(`${dir}/`) || f.startsWith(dir.replace(/^src/, 'dist'))), `package.json files ships ${dir}`);
  }
  assert.ok(files.includes('!dist/ee/'), 'dist/ee must stay out of the npm package');
});
