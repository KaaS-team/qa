// WQ4 tracker dry run: print the issue file-bug would file, with no network call and no token read.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { bugBody, fingerprint } from '../src/integrations/bugs.ts';
import type { RunV1 } from '../src/contracts/index.ts';
import type { Fetcher } from '../src/integrations/http.ts';
import { alertMonitor, monitorBug, planIssue, renderPlan } from '../src/tracker/index.ts';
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

// Q6 monitor alerts: the issue a failed monitor run files, planned by default and filed when asked.
const monitor = { id: 'checkout', name: 'Checkout', target_url: 'https://user:pw@shop.acme.dev/cart?token=abc' };
const failedRun: RunV1 = {
  schema: 'run.v1',
  id: 'run-20261203100000',
  trigger: 'schedule',
  target_url: monitor.target_url,
  commit: '0000000',
  cache_mode: 'live',
  started_at: '2026-12-03T10:00:00.000Z',
  cases: [
    { test_id: 'add-to-cart', status: 'passed' },
    { test_id: 'pay', status: 'failed' },
  ],
};
const ix = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/integrations/${name}.json`, import.meta.url), 'utf8'));

test('tracker: a monitor bug names the failing tests and drops credentials from the target', () => {
  const b = monitorBug(monitor, failedRun);
  assert.equal(b.title, 'Monitor Checkout failed: pay');
  assert.deepEqual(b.repro_steps, ['Run test pay against https://shop.acme.dev/cart: it ends failed']);
  assert.equal(b.actual, '1 of 2 tests did not pass: pay.');
  assert.doesNotMatch(JSON.stringify(b), /user:pw|token=abc/);
});

test('tracker: a monitor alert files to the configured tracker only when not a dry run', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kaas-qa-alert-'));
  writeFileSync(join(dir, 'jira.token'), 't\n');
  writeFileSync(join(dir, 'kaas-qa.config.json'), JSON.stringify({ tracker: { tracker: 'jira', site: 'https://acme.atlassian.net', project: 'PAY', tokenFile: join(dir, 'jira.token'), email: 'a@b.c' } }));
  const calls: string[] = [];
  const fetcher: Fetcher = async (url, init) => {
    calls.push(`${init?.method} ${url}`);
    return { status: 200, json: async () => (url.endsWith('/search/jql') ? ix('jira-search-empty') : ix('jira-create')) };
  };
  const dry = await alertMonitor(dir, monitor, failedRun, { dryRun: true, fetcher });
  assert.equal(calls.length, 0, 'the dry run made a network call');
  const planned = JSON.parse(readFileSync(dry.path!, 'utf8'));
  assert.equal(planned.issue.destination, 'PAY');
  assert.equal(planned.issue.fingerprint, dry.fingerprint);
  const filed = await alertMonitor(dir, monitor, failedRun, { dryRun: false, fetcher });
  assert.deepEqual([filed.filed?.id, filed.filed?.duplicate, filed.fingerprint], ['PAY-8', false, dry.fingerprint]);
  assert.deepEqual(calls, ['POST https://acme.atlassian.net/rest/api/3/search/jql', 'POST https://acme.atlassian.net/rest/api/3/issue']);
});

// The MCP file-bug tool has the CLI's --dry-run: an agent can preview the issue with no token read or network call.
test('tracker: MCP file-bug with dryRun returns the planned issue and never reads the token or calls out', async () => {
  const { handleMessage } = await import('../src/mcp/protocol.ts');
  const { scopesFor } = await import('../src/mcp/server.ts');
  const dir = mkdtempSync(join(tmpdir(), 'kaas-qa-tracker-mcp-'));
  const args = { tracker: 'jira', site: 'https://acme.atlassian.net', project: 'PAY', tokenFile: join(dir, 'missing'), bug };
  const call = async (a: Record<string, unknown>) =>
    (await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'file-bug', arguments: a } }, { scopes: scopesFor('write') })) as {
      result?: { content: { text: string }[]; isError: boolean };
    };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (() => assert.fail('the dry run made a network call')) as typeof fetch;
  try {
    const r = await call({ ...args, dryRun: true });
    assert.equal(r.result?.isError, false, r.result?.content[0]?.text);
    const data = JSON.parse(r.result!.content[0]!.text) as { dryRun: boolean; planned: unknown };
    assert.equal(data.dryRun, true);
    assert.deepEqual(data.planned, planIssue(args));
  } finally {
    globalThis.fetch = realFetch;
  }
  // Without dryRun the same input tries to file and fails on the missing token, so dryRun is what kept it offline.
  const real = await call(args);
  assert.equal(real.result?.isError, true);
  assert.match(real.result!.content[0]!.text, /could not finish/);
});
