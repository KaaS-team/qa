// The emulator job cannot run in `npm run check`, so this pins its shape: the path filter, the timeout,
// the fixture build and the Maestro flow. A workflow lives in .github/workflows once installed, in ci/workflows until then.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const root = new URL('..', import.meta.url).pathname;

function workflow(name: string): string {
  for (const dir of ['.github/workflows', 'ci/workflows']) {
    const path = join(root, dir, `${name}.yml`);
    if (existsSync(path)) return readFileSync(path, 'utf8');
  }
  assert.fail(`${name}.yml is in neither .github/workflows nor ci/workflows`);
}

/** The quoted entries under `paths:` of the pull_request trigger. */
function pathFilter(flow: string): string[] {
  const block = flow.match(/pull_request:\n\s+paths:\n((?:\s+- .*\n)+)/)?.[1] ?? '';
  return [...block.matchAll(/- '?([^'\n]+)'?/g)].map((m) => m[1]!.trim());
}

test('the mobile workflow runs on pull requests that touch src/mobile or the Android fixture', () => {
  const paths = pathFilter(workflow('mobile'));
  assert.ok(paths.includes('src/mobile/**'));
  assert.ok(paths.includes('tests/fixtures/android/**'));
});

test('the mobile job has a 15 minute timeout on a Linux runner', () => {
  const flow = workflow('mobile');
  assert.match(flow, /timeout-minutes: 15\n/);
  assert.match(flow, /runs-on: ubuntu-latest/);
});

test('the job boots the Google emulator with KVM, installs the fixture APK and runs the Maestro flow', () => {
  const flow = workflow('mobile');
  assert.match(flow, /target: google_apis/);
  assert.match(flow, /kvm/);
  assert.match(flow, /assembleDebug/);
  assert.match(flow, /adb install .*app-debug\.apk/);
  assert.match(flow, /maestro test tests\/fixtures\/android\/flow\.yaml/);
});

test('the fixture flow targets the fixture app and the source declares that id', () => {
  const flow = readFileSync(join(root, 'tests/fixtures/android/flow.yaml'), 'utf8');
  const id = flow.match(/^appId: (\S+)/m)?.[1];
  assert.equal(id, 'dev.kaas.fixture');
  assert.match(readFileSync(join(root, 'tests/fixtures/android/app/build.gradle'), 'utf8'), new RegExp(`applicationId '${id}'`));
  for (const text of flow.matchAll(/(?:assertVisible|tapOn): "([^"]+)"/g)) {
    const src = readFileSync(join(root, 'tests/fixtures/android/app/src/main/java/dev/kaas/fixture/MainActivity.java'), 'utf8');
    assert.ok(src.includes(`"${text[1]}"`), `the app shows "${text[1]}"`);
  }
});
