// The runner tools image installs every tool in src/modes/tool.ts, pinned, and the workflow checks each one.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { TOOLS } from '../src/modes/tool.ts';

const root = join(import.meta.dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const runner = read('deploy/images/runner.Dockerfile');
const emulator = read('deploy/images/emulator.Dockerfile');
const versions = read('deploy/images/versions.sh');
const wfPath = existsSync(join(root, '.github/workflows/images.yml')) ? '.github/workflows/images.yml' : 'ci/workflows/images.yml';
const workflow = read(wfPath);

// How each tool lands in the image: a marker that proves it is installed, and the ARG that pins it.
const INSTALLED: Record<keyof typeof TOOLS, { marker: RegExp; pin: string }> = {
  k6: { marker: /grafana\/k6\/releases/, pin: 'K6_VERSION' },
  hurl: { marker: /hurl-\$\{HURL_VERSION\}/, pin: 'HURL_VERSION' },
  schemathesis: { marker: /pipx install "schemathesis==\$\{SCHEMATHESIS_VERSION\}"/, pin: 'SCHEMATHESIS_VERSION' },
  zap: { marker: /zap-baseline\.py/, pin: 'ZAP_VERSION' },
  promptfoo: { marker: /promptfoo@\$\{PROMPTFOO_VERSION\}/, pin: 'PROMPTFOO_VERSION' },
  maestro: { marker: /maestro\.zip/, pin: 'MAESTRO_VERSION' },
  odiff: { marker: /odiff-bin@\$\{ODIFF_VERSION\}/, pin: 'ODIFF_VERSION' },
  'mobile-mcp': { marker: /@mobilenext\/mobile-mcp@\$\{MOBILE_MCP_VERSION\}/, pin: 'MOBILE_MCP_VERSION' },
};

test('every tool in TOOLS is installed in the runner image and has a binary on PATH', () => {
  for (const [name, { bin }] of Object.entries(TOOLS)) {
    const spec = INSTALLED[name as keyof typeof TOOLS];
    assert.ok(spec, `${name} has no entry in this test; add how the image installs it`);
    assert.match(runner, spec.marker, `${name} is not installed in runner.Dockerfile`);
    assert.ok(versions.includes(bin) || bin === 'zap-baseline.py' || name === 'schemathesis', `${bin} is not checked in versions.sh`);
  }
  assert.deepEqual(Object.keys(INSTALLED).sort(), Object.keys(TOOLS).sort(), 'test and TOOLS list differ');
  assert.match(runner, /ln -s \/zap\/zap-baseline\.py \/usr\/local\/bin\/zap-baseline\.py/);
  assert.match(runner, /ln -s \/opt\/maestro\/bin\/maestro \/usr\/local\/bin\/maestro/);
  assert.match(runner, /\/usr\/local\/bin\/mobile-mcp/);
});

test('every tool version is pinned to an exact number', () => {
  for (const { pin } of Object.values(INSTALLED)) {
    assert.match(runner, new RegExp(`^ARG ${pin}=\\d+\\.\\d+\\.\\d+$`, 'm'), `${pin} is not pinned`);
  }
  assert.match(runner, /^ARG PLAYWRIGHT_VERSION=\d+\.\d+\.\d+$/m);
  assert.doesNotMatch(runner, /@latest|:latest|\/latest\//);
});

test('the runner has Node, Playwright Chromium, no credentials and a non-root user', () => {
  assert.match(runner, /^ARG NODE_VERSION=22$/m);
  assert.match(runner, /playwright install --with-deps chromium/);
  assert.doesNotMatch(runner + emulator, /API_KEY|ANTHROPIC|sk-/);
  const user = runner.split('\n').filter((l) => l.startsWith('USER ')).at(-1);
  assert.equal(user, 'USER node');
});

test('the emulator image builds on the runner and needs KVM', () => {
  assert.match(emulator, /^FROM \$\{RUNNER_IMAGE\}$/m);
  assert.match(emulator, /^ARG RUNNER_IMAGE=kaas-qa-runner$/m);
  assert.match(emulator, /system-images;android-/);
  assert.match(read('deploy/images/emulator-start.sh'), /\/dev\/kvm/);
});

test('the version script runs each tool and the workflow runs it, path filtered', () => {
  for (const cmd of ['playwright --version', 'k6 version', 'hurl --version', 'st --version', 'promptfoo --version', 'odiff --version', 'maestro --version', 'zap-baseline.py', 'mobile-mcp']) {
    assert.ok(versions.includes(cmd), `versions.sh misses ${cmd}`);
  }
  assert.match(workflow, /paths:\s*\n\s*- 'deploy\/images\/\*\*'/);
  assert.match(workflow, /docker build -f deploy\/images\/runner\.Dockerfile/);
  assert.match(workflow, /docker build -f deploy\/images\/emulator\.Dockerfile/);
  assert.match(workflow, /versions\.sh/);
});
