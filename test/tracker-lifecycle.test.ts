// A16: issue lifecycle. One issue per fingerprint, auto-resolve after N quiet runs, reopen on return.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FindingV1 } from '../src/contracts/index.ts';
import { ingestRun, setStatus, type IssueStore } from '../src/tracker/index.ts';

const f = (fingerprint: string, extra: Partial<FindingV1> = {}): FindingV1 => ({
  schema: 'finding.v1', id: `f-${fingerprint}`, run_id: 'r', mode: 'api', kind: 'server-error', severity: 'major',
  title: `Problem ${fingerprint}`, fingerprint, evidence_refs: [], ...extra,
});
const empty = (): IssueStore => ({ issues: [], runs: [] });

test('lifecycle: the same fingerprint is one issue across runs', () => {
  let s = ingestRun(empty(), 'r1', [f('a'), f('a')]);
  s = ingestRun(s, 'r2', [f('a', { evidence_refs: ['e2'] })]);
  assert.equal(s.issues.length, 1);
  assert.equal(s.issues[0]!.first_run, 'r1');
  assert.equal(s.issues[0]!.last_seen_run, 'r2');
  assert.deepEqual(s.issues[0]!.evidence_refs, ['e2']);
});

test('lifecycle: a finding unseen for N runs resolves, and not before', () => {
  let s = ingestRun(empty(), 'r1', [f('a')], 2);
  s = ingestRun(s, 'r2', [], 2);
  assert.equal(s.issues[0]!.status, 'open');
  s = ingestRun(s, 'r3', [], 2);
  assert.equal(s.issues[0]!.status, 'resolved');
  assert.equal(s.issues[0]!.resolved_by, 'auto');
});

test('lifecycle: a sighting resets the quiet count, and a resolved issue reopens', () => {
  let s = ingestRun(empty(), 'r1', [f('a')], 2);
  s = ingestRun(s, 'r2', [], 2);
  s = ingestRun(s, 'r3', [f('a')], 2);
  s = ingestRun(s, 'r4', [], 2);
  assert.equal(s.issues[0]!.status, 'open');
  s = ingestRun(s, 'r5', [], 2);
  assert.equal(s.issues[0]!.status, 'resolved');
  s = ingestRun(s, 'r6', [f('a')], 2);
  assert.equal(s.issues[0]!.status, 'open');
});

test('lifecycle: ignored stays ignored, and ingesting a run twice changes nothing', () => {
  let s = ingestRun(empty(), 'r1', [f('a')]);
  assert.ok(setStatus(s, 'a', 'ignored'));
  assert.equal(setStatus(s, 'nope', 'ignored'), false);
  s = ingestRun(s, 'r2', [f('a')]);
  assert.equal(s.issues[0]!.status, 'ignored');
  const again = ingestRun(s, 'r2', []);
  assert.equal(again, s);
});
