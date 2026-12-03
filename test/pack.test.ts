// The npm pack ships what a built install reads at runtime: the dashboard CSS beside the source tree.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const root = join(import.meta.dirname, '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

// --ignore-scripts skips the prepack build; the file list comes from `files` alone.
const packed = (): Set<string> => {
  const out = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: root, encoding: 'utf8' });
  const [entry] = JSON.parse(out) as { files: { path: string }[] }[];
  return new Set(entry!.files.map((f) => f.path));
};

test('the pack ships the dashboard CSS', () => {
  const files = packed();
  const css = [
    'src/dashboard/dashboard.css',
    ...readdirSync(join(root, 'src/dashboard/vendor/ui'))
      .filter((f) => f.endsWith('.css'))
      .map((f) => `src/dashboard/vendor/ui/${f}`),
  ];
  assert.ok(css.length > 1);
  const missing = css.filter((f) => !files.has(f));
  assert.deepEqual(missing, [], `missing from npm pack: ${missing.join(', ')}`);
});

test('the package can be released and names itself', () => {
  assert.notEqual(pkg.private, true, 'package.json must not set private: true');
  assert.match(pkg.description, /Built by KaaS, kaas\.team/);
});
