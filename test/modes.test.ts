// The shared mode kit: tools resolve from an override or PATH and fail with an install hint; findings round-trip,
// are scrubbed before storage, and a bad finding is refused.
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { FindingV1 } from '../src/contracts/index.ts';
import { ToolMissing, readFindings, resolveTool, runTool, writeFindings } from '../src/modes/index.ts';

const tmp = () => mkdtempSync(join(tmpdir(), 'kaas-qa-modes-'));

test('resolveTool finds a tool on PATH, honours the override, and names the install when missing', async () => {
  const dir = tmp();
  const bin = join(dir, 'k6');
  writeFileSync(bin, '#!/bin/sh\necho "k6 $1"\n');
  chmodSync(bin, 0o755);
  assert.equal(resolveTool('k6', { PATH: dir }), bin);
  assert.equal(resolveTool('k6', { PATH: '', KAAS_QA_K6_BIN: bin }), bin);
  assert.throws(() => resolveTool('hurl', { PATH: dir }), (e: unknown) => e instanceof ToolMissing && /hurl\.dev/.test((e as Error).message));
  const r = await runTool(bin, ['version']);
  assert.deepEqual([r.code, r.stdout.trim(), r.timedOut], [0, 'k6 version', false]);
});

const base: FindingV1 = {
  schema: 'finding.v1',
  id: 'f-1',
  run_id: 'run-1',
  mode: 'api',
  kind: 'server-error',
  severity: 'major',
  title: 'POST /orders failed for card 4242 4242 4242 4242',
  fingerprint: 'api:POST /orders:500',
  evidence_refs: [],
};

test('findings round-trip, with a card number scrubbed from the title', () => {
  const cwd = tmp();
  writeFindings(cwd, [base]);
  const got = readFindings(cwd, 'run-1');
  assert.equal(got.length, 1);
  assert.doesNotMatch(got[0]!.title, /4242 4242/);
  assert.equal(readFindings(cwd).length, 1);
});

test('a finding that breaks the schema or has an unsafe id is refused', () => {
  const cwd = tmp();
  assert.throws(() => writeFindings(cwd, [{ ...base, mode: 'desktop' as FindingV1['mode'] }]));
  assert.throws(() => writeFindings(cwd, [{ ...base, run_id: '../x' }]));
});

test('the findings command lists worst first and hides resolved ones with --open', async () => {
  const cwd = tmp();
  writeFindings(cwd, [
    { ...base, id: 'f-small', severity: 'minor', title: 'Small problem' },
    { ...base, id: 'f-big', severity: 'critical', title: 'Big problem' },
    { ...base, id: 'f-done', severity: 'critical', title: 'Fixed problem', status: 'resolved' },
  ]);
  const cmd = (await import('../src/cli/commands/findings.ts')).default;
  const lines: string[] = [];
  const ctx = { argv: ['--open'], cwd, out: (l: string) => lines.push(l), err: (l: string) => lines.push(l) };
  assert.equal(await cmd.run(ctx as Parameters<typeof cmd.run>[0]), 0);
  assert.equal(lines.length, 2);
  assert.ok(lines[0]!.includes('Big problem') && lines[0]!.startsWith('critical'));
  assert.ok(lines[1]!.includes('Small problem'));
});
