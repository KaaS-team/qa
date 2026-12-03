// The browser jobs cannot run in `npm run check`, so this pins their shape instead: each runs Chromium and
// uploads its screenshots. A workflow lives in .github/workflows once installed, in ci/pending-workflows until then.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { SCREENS_DIR } from '../tests/fixtures/serve.ts';

const root = new URL('..', import.meta.url).pathname;

function workflow(name: string): string {
  for (const dir of ['.github/workflows', 'ci/pending-workflows']) {
    const path = join(root, dir, `${name}.yml`);
    if (existsSync(path)) return readFileSync(path, 'utf8');
  }
  assert.fail(`${name}.yml is in neither .github/workflows nor ci/pending-workflows`);
}

/** The `path:` of the upload-artifact step named `name`, which must run even when the job fails. */
function uploadPath(flow: string, name: string): string {
  const step = flow.match(new RegExp(`- uses: actions/upload-artifact@v\\d+\\n((?:\\s{8}.*\\n?)*)`))?.[1] ?? '';
  assert.match(step, /if: always\(\)/, 'the upload runs on failure too');
  assert.match(step, new RegExp(`name: ${name}\\n`));
  assert.match(step, /if-no-files-found: error/, 'a run with no screenshots fails');
  return step.match(/path: (\S+)/)?.[1]?.replace(/\/$/, '') ?? '';
}

test('the e2e job runs the browser tests in Chromium and uploads their screenshots', () => {
  const flow = workflow('e2e');
  assert.match(flow, /npx playwright install --with-deps chromium/);
  assert.match(flow, /- run: npm run e2e\n/);
  assert.equal(uploadPath(flow, 'e2e-screens'), SCREENS_DIR);

  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.match(pkg.scripts.e2e, /tests\/e2e\/\*\.e2e\.ts/);
  const writers = readdirSync(join(root, 'tests/e2e'))
    .filter((f) => f.endsWith('.e2e.ts'))
    .filter((f) => /SCREENS_DIR/.test(readFileSync(join(root, 'tests/e2e', f), 'utf8')));
  assert.ok(writers.length > 0, `no tests/e2e/*.e2e.ts writes screenshots to ${SCREENS_DIR}`);
});

test('the dashboard job uploads the folder its screenshots go to', () => {
  const flow = workflow('dashboard');
  assert.match(flow, /npx playwright install --with-deps chromium/);
  const out = flow.match(/node src\/dashboard\/screens\.ts .*--out (\S+)/)?.[1];
  assert.ok(out, 'the dashboard job runs screens.ts with --out');
  assert.equal(uploadPath(flow, 'dashboard-screens'), out);
});

test('the main check stays browser-free and the old workflow copies are gone', () => {
  assert.doesNotMatch(readFileSync(join(root, '.github/workflows/check.yml'), 'utf8'), /playwright install/);
  const old = join(root, 'docs/cloud/workflows');
  assert.deepEqual(existsSync(old) ? readdirSync(old) : [], [], 'docs/cloud/workflows is a second copy');
});
