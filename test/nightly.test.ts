import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { FindingV1 } from '../src/contracts/index.ts';
import { writeFindings } from '../src/modes/index.ts';
import { runNightly, type Step } from '../src/nightly/index.ts';

const finding = (id: string, fp: string): FindingV1 => ({
  schema: 'finding.v1', id, run_id: 'r1', mode: 'a11y', kind: 'wcag', severity: 'minor', title: `t ${id}`, fingerprint: fp, evidence_refs: [],
});
const dir = () => mkdtempSync(join(tmpdir(), 'nightly-'));

test('a failing step does not stop later steps', async () => {
  const ran: string[] = [];
  const steps: Step[] = [
    { name: 'a', async run() { ran.push('a'); throw new Error('boom'); } },
    { name: 'b', async run() { ran.push('b'); return 'fine'; } },
  ];
  const { digest } = await runNightly({ cwd: dir(), steps });
  assert.deepEqual(ran, ['a', 'b']);
  assert.deepEqual(digest.steps.map((s) => s.status), ['failed', 'ok']);
  assert.equal(digest.steps[0]!.note, 'boom');
  assert.equal(digest.ok, false);
});

test('a step past its time box is stopped and the next one runs', async () => {
  const steps: Step[] = [
    { name: 'slow', timeoutMs: 20, run: ({ signal }) => new Promise((r) => signal.addEventListener('abort', () => r())) },
    { name: 'next', async run() {} },
  ];
  const { digest } = await runNightly({ cwd: dir(), steps });
  assert.deepEqual(digest.steps.map((s) => s.status), ['timeout', 'ok']);
});

test('a skipped step is recorded and not run', async () => {
  let ran = false;
  const { digest } = await runNightly({ cwd: dir(), steps: [{ name: 's', skip: true, async run() { ran = true; } }] });
  assert.equal(ran, false);
  assert.equal(digest.steps[0]!.status, 'skipped');
  assert.equal(digest.ok, true);
});

test('the digest holds only findings new since the last night', async () => {
  const cwd = dir();
  const step = (...f: FindingV1[]): Step => ({ name: 'mode', async run() { writeFindings(cwd, f); } });
  const one = await runNightly({ cwd, steps: [step(finding('f1', 'fp1'))] });
  assert.deepEqual(one.digest.new_findings.map((f) => f.fingerprint), ['fp1']);
  const two = await runNightly({ cwd, steps: [step(finding('f1', 'fp1'), finding('f2', 'fp2'))] });
  assert.deepEqual(two.digest.new_findings.map((f) => f.fingerprint), ['fp2']);
  assert.equal(JSON.parse(readFileSync(two.path, 'utf8')).new_findings.length, 1);
});
