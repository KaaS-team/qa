// The iOS job needs macOS and a simulator, so it cannot run in `npm run check`. This pins its shape:
// manual and nightly only, a simulator boot, the fixture build and the Maestro flow.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const root = new URL('..', import.meta.url).pathname;

function workflow(): string {
  for (const dir of ['.github/workflows', 'ci/workflows']) {
    const path = join(root, dir, 'mobile-ios.yml');
    if (existsSync(path)) return readFileSync(path, 'utf8');
  }
  assert.fail('mobile-ios.yml is in neither .github/workflows nor ci/workflows');
}

/** The top-level keys under `on:`. */
function triggers(flow: string): string[] {
  const block = flow.match(/^on:\n((?:[ \t]+.*\n|\n)+)/m)?.[1] ?? '';
  return [...block.matchAll(/^ {2}([a-z_]+):/gm)].map((m) => m[1]!);
}

test('the iOS workflow never runs on pull_request', () => {
  const flow = workflow();
  const on = triggers(flow);
  assert.ok(on.length > 0, 'found the triggers');
  assert.ok(!on.includes('pull_request'));
  assert.ok(!on.includes('pull_request_target'));
  assert.ok(!on.includes('push'));
});

test('it runs only on a schedule and by hand', () => {
  assert.deepEqual(triggers(workflow()).sort(), ['schedule', 'workflow_dispatch']);
});

test('the job runs on macOS, boots a simulator and runs the Maestro flow', () => {
  const flow = workflow();
  assert.match(flow, /runs-on: macos-/);
  assert.match(flow, /timeout-minutes: \d+/);
  assert.match(flow, /simctl boot/);
  assert.match(flow, /simctl install/);
  assert.match(flow, /maestro test tests\/fixtures\/ios\/flow\.yaml/);
});

test('the fixture flow targets the fixture app and the source shows the texts it asserts', () => {
  const flow = readFileSync(join(root, 'tests/fixtures/ios/flow.yaml'), 'utf8');
  const id = flow.match(/^appId: (\S+)/m)?.[1];
  assert.equal(id, 'dev.kaas.fixture');
  assert.match(readFileSync(join(root, 'tests/fixtures/ios/Info.plist'), 'utf8'), new RegExp(`<string>${id}</string>`));
  const src = readFileSync(join(root, 'tests/fixtures/ios/App.swift'), 'utf8');
  for (const text of flow.matchAll(/(?:assertVisible|tapOn): "([^"]+)"/g)) {
    assert.ok(src.includes(`"${text[1]}"`), `the app shows "${text[1]}"`);
  }
});
