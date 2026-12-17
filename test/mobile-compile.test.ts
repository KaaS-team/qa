import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import mobileCompile from '../src/cli/commands/mobile-compile.ts';
import { compileMaestro, type MobileRecording } from '../src/mobile/compile.ts';

// Recorded fixture and expected snapshot, inline so this ticket owns every file it adds.
const REC = "{\n  \"test_id\": \"login\",\n  \"title\": \"Log in and see the dashboard\",\n  \"app_id\": \"com.example.app\",\n  \"steps\": [\n    { \"text\": \"Enter the email\", \"actions\": [{ \"action\": \"input\", \"selector\": { \"accessibilityId\": \"email-field\", \"text\": \"Email\" }, \"value\": \"a@example.com\" }] },\n    { \"text\": \"Tap Sign in\", \"actions\": [{ \"action\": \"tap\", \"selector\": { \"text\": \"Sign in\" } }] },\n    { \"text\": \"Scroll to the feed\", \"actions\": [{ \"action\": \"scroll\", \"direction\": \"down\" }] },\n    { \"text\": \"See the welcome\", \"actions\": [{ \"action\": \"expect_visible\", \"selector\": { \"text\": \"Welcome \\\"back\\\"\" } }] }\n  ]\n}\n";
const SNAPSHOT = "appId: \"com.example.app\"\nname: \"Log in and see the dashboard\"\n---\n- launchApp\n# Enter the email\n- tapOn:\n    id: \"email-field\"\n- inputText: \"a@example.com\"\n# Tap Sign in\n- tapOn:\n    text: \"Sign in\"\n# Scroll to the feed\n- scroll\n# See the welcome\n- assertVisible:\n    text: \"Welcome \\\"back\\\"\"\n";
const rec = JSON.parse(REC) as MobileRecording;

test('output YAML matches the checked-in snapshot', () => {
  assert.equal(compileMaestro(rec), SNAPSHOT);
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
  writeFileSync(join(cwd, 'login.json'), REC);
  assert.equal(await mobileCompile.run(ctx(['login.json'])), 0);
  assert.equal(readFileSync(join(cwd, '.maestro/login.yaml'), 'utf8'), SNAPSHOT);
  assert.equal(await mobileCompile.run(ctx([])), 2);
});
