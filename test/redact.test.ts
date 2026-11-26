// Redaction guard: seeded PII must never reach a file written through writeEvidenceFile.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { defaultRules, loadRules, luhn, maskScreenshotOptions, redactBody, redactText, writeEvidenceFile } from '../src/redact/index.ts';

const CARD = '4242424242424242';
const CARD_SPACED = '4242 4242 4242 4242';
const CARD_DASH = '4242-4242-4242-4242';
const EMAIL = 'jane.doe@example.com';
const SSN = '123-45-6789';
const SECRETS = [CARD, CARD_SPACED, CARD_DASH, EMAIL, SSN, 'hunter2-pass', 'sk_live_abcdef123456'];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

test('card, email and ssn never reach disk in any evidence file', () => {
  const root = mkdtempSync(join(tmpdir(), 'kaas-redact-'));
  const w = (p: string, d: string) => writeEvidenceFile(root, p, d);
  w('console.log', `user ${EMAIL} paid with ${CARD_SPACED}`);
  w('network/req-1.json', JSON.stringify({ email: EMAIL, card_number: CARD, note: `ssn ${SSN}`, password: 'hunter2-pass', nested: [{ card: CARD_DASH }], n: 4242424242424242 }));
  w('network/form.txt', redactBody(`email=${encodeURIComponent(EMAIL)}&password=hunter2-pass&cc=${CARD}`, 'application/x-www-form-urlencoded'));
  w('network/trace.network', `${JSON.stringify({ type: 'resource', headers: { authorization: 'Bearer sk_live_abcdef123456' }, body: CARD })}\nnot json ${EMAIL}`);
  w('trace/0.trace', JSON.stringify({ type: 'log', message: `fill ${EMAIL}`, params: { value: CARD } }));
  w('dom/step-1.html', `<p>${EMAIL}</p><span>${CARD_SPACED}</span><b>${SSN}</b>`);
  w('har/run.har', JSON.stringify({ log: { entries: [{ request: { postData: { text: JSON.stringify({ card: CARD }) } }, response: { content: { text: EMAIL } } }] } }));
  const files = walk(root).filter((f) => !f.endsWith('.png'));
  assert.ok(files.length >= 7);
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    for (const s of SECRETS) assert.ok(!text.includes(s), `${f} still has ${s}`);
  }
});

test('an unscrubbable file type is refused and a path escape fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'kaas-redact-'));
  assert.throws(() => writeEvidenceFile(root, 'trace.zip', 'x'), /cannot scrub/);
  assert.throws(() => writeEvidenceFile(root, '../out.txt', 'x'), /escapes/);
});

test('luhn keeps order numbers and scrubs real card numbers', () => {
  assert.ok(luhn(CARD));
  assert.equal(redactText('order 1234567890123'), 'order 1234567890123');
  assert.equal(redactText(`card ${CARD_DASH}`), 'card [REDACTED:card]');
});

test('rules load, extend and reject bad input', () => {
  const r = loadRules({ selectors: ['.acct'], keys: ['Employee_Id'], patterns: [{ name: 'emp', regex: 'EMP-\\d+' }] });
  assert.ok(r.selectors.includes('.acct') && r.selectors.includes('input[type=password]'));
  assert.equal(redactText('id EMP-4412', r), 'id [REDACTED:emp]');
  assert.equal(redactBody('{"employee_id":"x1"}', 'application/json', r), '{"employee_id":"[REDACTED:key]"}');
  assert.equal(redactText(EMAIL, loadRules({ email: false })), EMAIL);
  assert.throws(() => loadRules({ bogus: 1 }), /unknown/);
  assert.throws(() => loadRules({ patterns: [{ name: 'x', regex: '(' }] }), /valid/);
  assert.deepEqual(loadRules(undefined), defaultRules);
});

test('screenshot masking injects overlays for detected text and returns selector masks', async () => {
  const calls: unknown[] = [];
  const page = {
    async evaluate(_fn: unknown, arg: unknown) {
      calls.push(arg);
      return Array.isArray(arg) ? undefined : [{ x: 1, y: 2, width: 30, height: 10 }];
    },
    locator: (s: string) => ({ selector: s }),
  };
  const m = await maskScreenshotOptions(page as never);
  assert.equal(m.boxes.length, 1);
  assert.equal(m.options.mask.length, defaultRules.selectors.length);
  await m.cleanup();
  assert.equal(calls.length, 3);
});
