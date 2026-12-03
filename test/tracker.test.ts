// WQ4 tracker dry run: print the issue file-bug would file, with no network call and no token read.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { bugBody, fingerprint } from '../src/integrations/bugs.ts';
import { planIssue, renderPlan } from '../src/tracker/index.ts';
import fileBug from '../src/cli/commands/file-bug.ts';

const bug = {
  flow: 'checkout',
  title: 'Checkout total is wrong',
  repro_steps: ['Add a hat', 'Open checkout'],
  expected: 'Total is $20',
  actual: 'Total is $0\n    at render (/srv/app/cart.js:12:5)',
  evidence_links: ['https://qa.acme.dev/runs/r1'],
};

test('tracker: the plan matches what file-bug sends', () => {
  const p = planIssue({ tracker: 'jira', site: 'https://acme.atlassian.net', project: 'PAY', tokenFile: '/nowhere', bug });
  assert.equal(p.tracker, 'jira');
  assert.equal(p.destination, 'PAY');
  assert.equal(p.title, 'Checkout total is wrong');
  assert.deepEqual(p.labels, ['kaas-qa']);
  assert.equal(p.fingerprint, fingerprint(bug));
  assert.equal(p.body, bugBody(bug, fingerprint(bug)));
  assert.doesNotMatch(p.body, /cart\.js/);
  const l = planIssue({ tracker: 'linear', teamId: 'team-1', bug });
  assert.equal(l.destination, 'team-1');
  assert.deepEqual(l.labels, []);
  assert.match(renderPlan(l), /^Dry run: would file to Linear team team-1, unless an open issue has fingerprint [0-9a-f]{16}\.\nTitle: Checkout total is wrong\n/);
});

test('tracker: the plan rejects bad input like file-bug does', () => {
  assert.throws(() => planIssue({ tracker: 'github', bug }), /jira or linear/);
  assert.throws(() => planIssue({ tracker: 'jira', bug }), /jira needs a project/);
  assert.throws(() => planIssue({ tracker: 'linear', bug }), /linear needs a teamId/);
  assert.throws(() => planIssue({ tracker: 'jira', project: 'PAY', bug: { title: 'x' } }), /flow and a title/);
});

test('tracker: file-bug --dry-run prints the issue and never reads the token or calls out', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kaas-qa-tracker-'));
  // tokenFile points nowhere: a real filing would fail reading it, the dry run must not try.
  writeFileSync(join(dir, 'bug.json'), JSON.stringify({ tracker: 'jira', site: 'https://acme.atlassian.net', project: 'PAY', tokenFile: join(dir, 'missing'), bug }));
  const realFetch = globalThis.fetch;
  globalThis.fetch = (() => assert.fail('the dry run made a network call')) as typeof fetch;
  const out: string[] = [];
  const err: string[] = [];
  try {
    const code = await fileBug.run({ argv: ['bug.json', '--dry-run'], cwd: dir, out: (l) => out.push(l), err: (l) => err.push(l) });
    assert.equal(code, 0, err.join('\n'));
  } finally {
    globalThis.fetch = realFetch;
  }
  const text = out.join('\n');
  assert.match(text, /^Dry run: would file to Jira project PAY/);
  assert.match(text, /Labels: kaas-qa/);
  assert.match(text, /## Steps to reproduce\n1\. Add a hat/);
  assert.match(text, /kaas-fingerprint: [0-9a-f]{16}/);
  // Without --dry-run the same file fails on the missing token, so the flag is what kept it offline.
  assert.equal(await fileBug.run({ argv: ['bug.json'], cwd: dir, out: () => {}, err: (l) => err.push(l) }), 1);
  assert.match(err.at(-1) ?? '', /ENOENT|no such file/);
  assert.equal(await fileBug.run({ argv: ['--dry-run'], cwd: dir, out: () => {}, err: (l) => err.push(l) }), 1);
  assert.match(err.at(-1) ?? '', /usage: kaas-qa file-bug <input.json> \[--dry-run\]/);
});
