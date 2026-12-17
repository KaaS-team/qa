import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { detectPlan, runCi, type CiDeps } from '../src/ci/index.ts';
import ci from '../src/cli/commands/ci.ts';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const pr = { pull_request: { number: 7, base: { sha: 'aaa' }, head: { sha: 'bbb' } } };

test('action.yml and both templates are well formed workflow YAML', () => {
  for (const f of ['action.yml', 'templates/pr.yml', 'templates/nightly.yml']) {
    const t = read(f);
    assert.ok(!t.includes('\t'), `${f}: tabs`);
    assert.ok(t.endsWith('\n'), `${f}: no final newline`);
    for (const line of t.split('\n')) assert.ok(line === '' || line.trimStart().startsWith('#') || /^ *(- )?[\w-]+:|^ *- |^ +[|>]|^ {6,}\S/.test(line), `${f}: odd line ${line}`);
  }
  const a = read('action.yml');
  assert.match(a, /^name: /m);
  assert.match(a, /using: composite/);
  assert.match(a, /kaas-qa ci/);
  assert.match(read('templates/pr.yml'), /^on:\n {2}pull_request:/m);
  assert.match(read('templates/pr.yml'), /KaaS-team\/qa@/);
  assert.match(read('templates/nightly.yml'), /cron: '/);
  assert.match(read('templates/nightly.yml'), /^ {2}schedule:/m);
});

test('detectPlan picks pull request or schedule from the env', () => {
  const ev = () => pr;
  assert.deepEqual(detectPlan({ GITHUB_EVENT_NAME: 'pull_request', GITHUB_REPOSITORY: 'o/r', GITHUB_EVENT_PATH: 'e.json' }, ev), { kind: 'pr', repo: 'o/r', number: 7, base: 'aaa', head: 'bbb' });
  assert.equal(detectPlan({ GITHUB_EVENT_NAME: 'schedule' }).kind, 'schedule');
  assert.equal(detectPlan({ GITHUB_EVENT_NAME: 'push' }).kind, 'none');
  assert.equal(detectPlan({ GITHUB_EVENT_NAME: 'pull_request' }, ev).kind, 'none');
});

test('runCi runs the verdict for a PR and the tick for a schedule', async () => {
  const calls: string[] = [];
  const deps: CiDeps = {
    runPr: async (o) => (calls.push(`pr ${o.number} ${o.post}`), { verdict: { verdict: 'fail', reasons: [{ message: 'broke' }] } }),
    tick: async () => (calls.push('tick'), [{ schedule: 's', run: 'r', ok: true }]),
  };
  const env = { GITHUB_EVENT_NAME: 'pull_request', GITHUB_REPOSITORY: 'o/r', GITHUB_REF: 'refs/pull/9/merge', GITHUB_BASE_REF: 'main', GITHUB_SHA: 'ccc', GITHUB_TOKEN: 't' };
  const r = await runCi({ cwd: '.', env, url: 'https://p.example' }, deps);
  assert.equal(r.ok, false);
  await assert.rejects(runCi({ cwd: '.', env }, deps), /--url/);
  const s = await runCi({ cwd: '.', env: { GITHUB_EVENT_NAME: 'schedule' } }, deps);
  assert.equal(s.ok, true);
  assert.deepEqual(calls, ['pr 9 github', 'tick']);
});

test('ci --help prints usage and exits 0 through the command shape', () => {
  assert.match(ci.usage, /^usage: kaas-qa ci/);
  assert.ok(ci.mcpExempt && ci.mcpExempt.split(/\s+/).length >= 4);
});

test('every scheduled repo workflow skips when main has not moved since it last passed', () => {
  const dir = new URL('../.github/workflows/', import.meta.url);
  const scheduled = readdirSync(dir).filter((f) => /^ {2}schedule:/m.test(readFileSync(new URL(f, dir), 'utf8')));
  assert.ok(scheduled.length >= 3, `found ${scheduled}`);
  for (const f of scheduled) {
    const t = readFileSync(new URL(f, dir), 'utf8');
    assert.match(t, new RegExp(`^ {2}changed:\\n {4}uses: \\./\\.github/workflows/changed\\.yml\\n {4}with:\\n {6}workflow: ${f.replace('.', '\\.')}\\n`, 'm'), `${f}: no changed guard`);
    const jobs = [...t.slice(t.indexOf('\njobs:\n')).matchAll(/^ {2}([\w-]+):\n/gm)].map((m) => m[1]!).filter((j) => j !== 'changed');
    for (const j of jobs) assert.match(t, new RegExp(`^ {2}${j}:\\n {4}needs: changed\\n {4}if: needs\\.changed\\.outputs\\.run == 'true'\\n`, 'm'), `${f}: job ${j} runs even when main is unchanged`);
  }
  const guard = read('.github/workflows/changed.yml');
  assert.match(guard, /"\$GITHUB_EVENT_NAME" = schedule/, 'a manual run must always run');
  assert.match(guard, /branch=main&status=success/);
});
