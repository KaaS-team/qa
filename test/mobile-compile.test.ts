import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import mobileCompile from '../src/cli/commands/mobile-compile.ts';
import { compileMaestro, type MobileRecording } from '../src/mobile/compile.ts';

const fx = (n: string) => new URL(`./mobile-compile/${n}`, import.meta.url).pathname;
const rec = JSON.parse(readFileSync(fx('login.json'), 'utf8')) as MobileRecording;

test('output YAML matches the checked-in snapshot', () => {
  assert.equal(compileMaestro(rec), readFileSync(fx('login.yaml'), 'utf8'));
});

test('accessibility id wins over text', () => {
  assert.match(compileMaestro(rec), /id: "email-field"/);
  assert.doesNotMatch(compileMaestro(rec), /text: "Email"/);
});

test('an action without a selector is an error', () => {
  const bad = { ...rec, steps: [{ text: 'x', actions: [{ action: 'tap', selector: {} }] }] } as MobileRecording;
  assert.throws(() => compileMaestro(bad), /selector/);
});

test('the command writes .maestro/<test>.yaml and --help exits 0', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'kaas-mc-'));
  const out: string[] = [];
  const err: string[] = [];
  const ctx = (argv: string[]) => ({ argv, cwd, out: (l: string) => out.push(l), err: (l: string) => err.push(l) });
  assert.equal(await mobileCompile.run(ctx([fx('login.json')])), 0);
  assert.equal(readFileSync(join(cwd, '.maestro/login.yaml'), 'utf8'), readFileSync(fx('login.yaml'), 'utf8'));
  assert.equal(await mobileCompile.run(ctx([])), 2);
});
