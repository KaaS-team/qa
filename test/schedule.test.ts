// WQ4 schedules runner: stored schedules fire on their cron, driven by a fake clock.
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { validate, type RunV1 } from '../src/contracts/index.ts';
import { runTest } from '../src/runner/agent.ts';
import { parseQaMarkdown } from '../src/runner/markdown.ts';
import { STATE_DIR } from '../src/runner/run.ts';
import type { SnapshotElement } from '../src/runner/types.ts';
import { dueSchedules, loadState, pickTests, runnerFire, schedulesPath, statePath, tick, trackerAlert, watch, type Clock, type Schedule } from '../src/schedule/index.ts';
import { alertsDir } from '../src/tracker/index.ts';
import schedule from '../src/cli/commands/schedule.ts';
import { RecordedModelClient } from './fakes/recorded-model.ts';
import { FakeDriver } from '../tests/fixtures/fake-driver.ts';
import { ScriptedModelClient, contactScript } from '../tests/fixtures/scripted-model.ts';

const sched = (id: string, cron: string, extra: Partial<Schedule> = {}): Schedule => ({
  id,
  name: id,
  kind: 'schedule',
  cron,
  target_url: 'https://staging.acme.dev',
  tests: [],
  enabled: true,
  ...extra,
});

function project(schedules: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'kaas-qa-sched-'));
  mkdirSync(join(dir, STATE_DIR), { recursive: true });
  writeFileSync(schedulesPath(dir), JSON.stringify(schedules));
  return dir;
}

/** A clock that only moves when the code under test sleeps. */
class FakeClock implements Clock {
  t: number;
  constructor(iso: string) {
    this.t = Date.parse(iso);
  }
  now = () => new Date(this.t);
  sleep = async (ms: number) => {
    this.t += ms;
  };
}

const fakeRun = (s: Schedule, at: Date, status: 'passed' | 'failed' = 'passed'): RunV1 => ({
  schema: 'run.v1',
  id: `run-${s.id}-${at.toISOString()}`,
  trigger: 'schedule',
  target_url: s.target_url,
  commit: '0000000',
  cache_mode: 'live',
  started_at: at.toISOString(),
  cases: [{ test_id: 't', status }],
});

test('schedule: due means a cron minute in (since, now], and paused schedules never fire', () => {
  const all = [sched('nightly', '0 2 * * *'), sched('five', '*/5 * * * *'), sched('off', '* * * * *', { enabled: false }), sched('bad', 'not a cron')];
  const due = (since: string, now: string) => dueSchedules(all, new Date(since), new Date(now)).map((s) => s.id);
  assert.deepEqual(due('2026-12-03T01:59:00Z', '2026-12-03T02:00:00Z'), ['nightly', 'five']);
  assert.deepEqual(due('2026-12-03T02:00:00Z', '2026-12-03T02:01:00Z'), []);
  assert.deepEqual(due('2026-12-03T02:01:00Z', '2026-12-03T02:04:59Z'), []);
  assert.deepEqual(due('2026-12-03T02:01:00Z', '2026-12-03T02:05:00Z'), ['five']);
});

test('schedule: watch fires each schedule on its minute with a fake clock', async () => {
  const dir = project([sched('nightly', '0 10 * * *'), sched('five', '*/5 * * * *'), sched('off', '* * * * *', { enabled: false })]);
  const clock = new FakeClock('2026-12-03T09:58:30Z');
  const fired: string[] = [];
  await watch({
    root: dir,
    clock,
    ticks: 9,
    fire: async (s) => {
      fired.push(`${clock.now().toISOString().slice(11, 16)} ${s.id}`);
      return fakeRun(s, clock.now());
    },
  });
  // Ticks at 09:58:30, then the top of each minute 09:59 to 10:06.
  assert.deepEqual(fired, ['10:00 nightly', '10:00 five', '10:05 five']);
  const state = loadState(dir);
  assert.equal(state.last_tick, '2026-12-03T10:06:00.000Z');
  assert.deepEqual(state.fired, { nightly: '2026-12-03T10:00:00.000Z', five: '2026-12-03T10:05:00.000Z' });
});

test('schedule: missed minutes fire once, the state survives between ticks, and failures are reported', async () => {
  const dir = project([sched('five', '*/5 * * * *'), sched('broken', '* * * * *')]);
  const fire = async (s: Schedule) => {
    if (s.id === 'broken') throw new Error('None of the tests in schedule broken exist in qa/.');
    return fakeRun(s, new Date(), 'failed');
  };
  // First tick looks back one minute only, so an old slot does not fire.
  let out = await tick({ root: dir, now: new Date('2026-12-03T10:02:00Z'), fire });
  assert.deepEqual(out, [{ schedule: 'broken', ok: false, error: 'None of the tests in schedule broken exist in qa/.' }]);
  // The host slept for an hour: 12 slots of `five` were missed, it fires once.
  out = await tick({ root: dir, now: new Date('2026-12-03T11:02:30Z'), fire });
  assert.deepEqual(out.map((f) => [f.schedule, f.ok]), [['five', false], ['broken', false]]);
  assert.equal(JSON.parse(readFileSync(statePath(dir), 'utf8')).last_tick, '2026-12-03T11:02:30.000Z');
  // A clock that went backwards looks back one minute instead of replaying.
  out = await tick({ root: dir, now: new Date('2026-12-03T10:03:30Z'), fire: async (s) => fakeRun(s, new Date()) });
  assert.deepEqual(out.map((f) => f.schedule), ['broken']);
});

test('schedule: a missing or broken schedules file fires nothing', async () => {
  const dir = project('not a list');
  assert.deepEqual(await tick({ root: dir, now: new Date('2026-12-03T10:00:00Z'), fire: async () => assert.fail('fired') }), []);
  writeFileSync(schedulesPath(dir), '{');
  assert.deepEqual(await tick({ root: dir, now: new Date('2026-12-03T10:00:00Z'), fire: async () => assert.fail('fired') }), []);
});

test('schedule: pickTests keeps the schedule order and an empty list means all', () => {
  const t = (id: string) => ({ id }) as Parameters<typeof pickTests>[0][number];
  const all = [t('a'), t('b'), t('c')];
  assert.deepEqual(pickTests(all, { id: 's', tests: [] }).map((x) => x.id), ['a', 'b', 'c']);
  assert.deepEqual(pickTests(all, { id: 's', tests: ['c', 'gone', 'a'] }).map((x) => x.id), ['c', 'a']);
  assert.throws(() => pickTests(all, { id: 's', tests: ['gone'] }), /None of the tests in schedule s/);
});

test('schedule: the runner fire runs the scheduled tests and stores a schedule run', async () => {
  const root = new URL('..', import.meta.url).pathname;
  const src = join(root, 'tests/fixtures/tests/contact.qa.md');
  const elements: SnapshotElement[] = [
    { ref: 'e1', role: 'link', name: 'Contact us' },
    { ref: 'e2', role: 'textbox', name: 'Your name' },
    { ref: 'e3', role: 'checkbox', name: 'Subscribe to news' },
    { ref: 'e4', role: 'button', name: 'Send' },
    { ref: 'e5', role: 'status', name: 'Thanks, Ada' },
  ];
  const scripted = new ScriptedModelClient(contactScript);
  assert.equal((await runTest(parseQaMarkdown(readFileSync(src, 'utf8'), 'contact.qa.md'), new FakeDriver(elements), scripted)).status, 'passed');
  const dir = project([sched('smoke', '0 * * * *', { tests: ['contact-form'] })]);
  mkdirSync(join(dir, 'qa'));
  copyFileSync(src, join(dir, 'qa', 'contact.qa.md'));
  const at = new Date('2026-12-03T10:00:00Z');
  const fire = runnerFire(dir, { model: new RecordedModelClient(scripted.recording), launch: async () => new FakeDriver(elements), now: () => at });
  const out = await tick({ root: dir, now: at, fire });
  assert.deepEqual(out, [{ schedule: 'smoke', run: 'run-20261203100000', ok: true }]);
  const stored = JSON.parse(readFileSync(join(dir, STATE_DIR, 'runs', 'run-20261203100000.json'), 'utf8')) as RunV1;
  assert.deepEqual(validate('run.v1', stored), []);
  assert.equal(stored.trigger, 'schedule');
  assert.equal(stored.target_url, 'https://staging.acme.dev');
  assert.deepEqual(stored.cases.map((c) => [c.test_id, c.status]), [['contact-form', 'passed']]);
});

test('schedule: the command lists schedules and rejects unknown subcommands', async () => {
  const dir = project([sched('nightly', '0 2 * * *'), sched('off', '* * * * *', { enabled: false })]);
  const out: string[] = [];
  const err: string[] = [];
  const ctx = (argv: string[]) => ({ argv, cwd: dir, out: (l: string) => out.push(l), err: (l: string) => err.push(l) });
  assert.equal(await schedule.run(ctx(['list'])), 0);
  assert.match(out[0] ?? '', /^on {2}nightly/);
  assert.match(out[1] ?? '', /^off off/);
  assert.equal(await schedule.run(ctx(['fire'])), 2);
  assert.equal(await schedule.run(ctx([])), 2);
  assert.match(err.at(-1) ?? '', /usage: kaas-qa schedule tick/);
  assert.equal(existsSync(statePath(dir)), false);
});

test('schedule: a monitor plans one tracker issue on its first failure, a dry run by default', async () => {
  const mon = sched('checkout', '* * * * *', { kind: 'monitor', name: 'Checkout', target_url: 'https://user:pw@shop.acme.dev/?k=secret' });
  const dir = project([mon, sched('nightly', '* * * * *')]);
  const realFetch = globalThis.fetch;
  globalThis.fetch = (() => assert.fail('the dry run made a network call')) as typeof fetch;
  const results = ['failed', 'failed', 'passed', 'failed'] as const;
  const lines: (string | undefined)[] = [];
  try {
    for (const [i, status] of results.entries()) {
      const at = new Date(Date.parse('2026-12-03T10:00:00Z') + i * 60_000);
      const out = await tick({ root: dir, now: at, fire: async (s) => fakeRun(s, at, status), alert: trackerAlert(dir) });
      lines.push(out.find((f) => f.schedule === 'checkout')?.alert);
      // A plain schedule never alerts, failed or not.
      assert.equal(out.find((f) => f.schedule === 'nightly')?.alert, undefined);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
  // First failure alerts, the second in the streak does not, a pass resets, the next failure alerts again.
  assert.match(lines[0] ?? '', /^dry run: would file "Monitor Checkout failed: t", planned issue in \.kaas-qa\/alerts\/checkout-run-checkout-/);
  assert.equal(lines[1], undefined);
  assert.equal(lines[2], undefined);
  assert.match(lines[3] ?? '', /^dry run: would file/);
  const files = readdirSync(alertsDir(dir));
  assert.equal(files.length, 2);
  const planned = JSON.parse(readFileSync(join(alertsDir(dir), files[0]!), 'utf8'));
  assert.equal(planned.dry_run, true);
  assert.match(planned.issue.body, /kaas-fingerprint: [0-9a-f]{16}/);
  assert.doesNotMatch(JSON.stringify(planned), /secret|user:pw/);
  assert.deepEqual(loadState(dir).failing, { checkout: 'run-checkout-2026-12-03T10:03:00.000Z' });
});

test('schedule: a monitor whose alert fails tries again on the next failed run', async () => {
  const dir = project([sched('checkout', '* * * * *', { kind: 'monitor' })]);
  const fire = async (s: Schedule) => fakeRun(s, new Date(), 'failed');
  let calls = 0;
  const alert = async () => {
    calls++;
    if (calls === 1) throw new Error('request failed with status 503');
    return 'filed PAY-1';
  };
  let out = await tick({ root: dir, now: new Date('2026-12-03T10:00:00Z'), fire, alert });
  assert.equal(out[0]?.alert, 'alert not raised: request failed with status 503');
  out = await tick({ root: dir, now: new Date('2026-12-03T10:01:00Z'), fire, alert });
  assert.equal(out[0]?.alert, 'filed PAY-1');
  out = await tick({ root: dir, now: new Date('2026-12-03T10:02:00Z'), fire, alert });
  assert.equal(out[0]?.alert, undefined);
  assert.equal(calls, 2);
});

test('schedule: --file-issues files through the tracker in the config, and is refused on list', async () => {
  const dir = project([]);
  const err: string[] = [];
  const ctx = (argv: string[]) => ({ argv, cwd: dir, out: () => {}, err: (l: string) => err.push(l) });
  assert.equal(await schedule.run(ctx(['list', '--file-issues'])), 2);
  assert.equal(await schedule.run(ctx(['tick', '--file-issues'])), 0, err.join('\n'));
  const mon = sched('checkout', '* * * * *', { kind: 'monitor' });
  const run = fakeRun(mon, new Date('2026-12-03T10:00:00Z'), 'failed');
  await assert.rejects(trackerAlert(dir, { file: true })(mon, run), /set tracker in kaas-qa.config.json/);
});
