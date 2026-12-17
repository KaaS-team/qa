import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));

function packed(): string[] {
  // --ignore-scripts skips prepack, so no build is needed to list the files.
  const out = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return JSON.parse(out)[0].files.map((f: { path: string }) => f.path);
}

test('version, lock file and changelog agree', () => {
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.match(readFileSync('CHANGELOG.md', 'utf8'), new RegExp(`^## ${pkg.version.replace(/\./g, '\\.')}$`, 'm'));
});

test('the npm package lists no test, secret, proprietary or source files', () => {
  const files = packed();
  assert.ok(files.includes('package.json') && files.includes('LICENSE'));
  const banned = [
    /^test\//, /^tests\//, /^src\/(?!dashboard\/(dashboard\.css|demo-video\.webm|vendor\/ui\/[^/]+\.css$))/, /^web\//, /^docs\//, /^scripts\//, /^ci\//, /^\.github\//,
    /^dist\/ee\//, /(^|\/)\.env/, /\.(pem|key|p12)$/, /(^|\/)(id_rsa|credentials|secrets?)(\.|$)/i,
    /\.test\.[jt]s$/, /\.e2e\.[jt]s$/,
  ];
  for (const f of files) {
    for (const re of banned) assert.ok(!re.test(f), `package ships ${f}`);
  }
});
