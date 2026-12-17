// A16: two-way sync with recorded Jira and Linear responses, and the sync command.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Fetcher } from '../src/integrations/http.ts';
import { syncIssues } from '../src/integrations/sync.ts';
import { loadStore, type IssueStore } from '../src/tracker/index.ts';
import sync from '../src/cli/commands/sync.ts';
import syncTool from '../src/mcp/tools/sync.ts';

const issue = (fp: string, extra = {}) => ({
  fingerprint: fp, title: `T ${fp}`, mode: 'api' as const, kind: 'server-error', severity: 'major' as const,
  evidence_refs: [], status: 'open' as const, first_run: 'r1', last_seen_run: 'r1', missed_runs: 0, ...extra,
});
const ok = (body: unknown) => ({ status: 200, json: async () => body });

test('sync: a Jira ticket closed there resolves here, an open one stays', async () => {
  const fetcher: Fetcher = async (url) => ok({ fields: { status: { statusCategory: { key: url.includes('PAY-1') ? 'done' : 'indeterminate' } } } });
  const store: IssueStore = {
    runs: ['r1'],
    issues: [issue('a', { external: { tracker: 'jira', id: 'PAY-1', url: 'u' } }), issue('b', { external: { tracker: 'jira', id: 'PAY-2', url: 'u' } })],
  };
  const r = await syncIssues(fetcher, { tracker: 'jira', site: 'https://x.atlassian.net', project: 'PAY', auth: { token: 't', email: 'e@x.dev' } }, store, { push: false });
  assert.deepEqual(r.pulled, ['a']);
  assert.equal(store.issues[0]!.status, 'resolved');
  assert.equal(store.issues[0]!.resolved_by, 'tracker');
  assert.equal(store.issues[1]!.status, 'open');
});

test('sync: a Linear ticket that is completed or canceled resolves here', async () => {
  const fetcher: Fetcher = async (_u, init) => ok({ data: { issue: { state: { type: JSON.parse(init!.body!).variables.id === 'ENG-1' ? 'canceled' : 'started' } } } });
  const store: IssueStore = {
    runs: [],
    issues: [issue('a', { external: { tracker: 'linear', id: 'ENG-1', url: 'u' } }), issue('b', { external: { tracker: 'linear', id: 'ENG-2', url: 'u' } })],
  };
  const r = await syncIssues(fetcher, { tracker: 'linear', teamId: 't', auth: { token: 'k' } }, store);
  assert.deepEqual(r.pulled, ['a']);
});

test('sync: new open issues are pushed once, and resolved ones are not', async () => {
  const calls: string[] = [];
  const fetcher: Fetcher = async (url, init) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    if (url.endsWith('/search/jql')) return ok({ issues: [] });
    return ok({ key: 'PAY-9' });
  };
  const store: IssueStore = { runs: [], issues: [issue('a'), issue('b', { status: 'resolved' })] };
  const target = { tracker: 'jira' as const, site: 'https://x.atlassian.net', project: 'PAY', auth: { token: 't' } };
  const r = await syncIssues(fetcher, target, store);
  assert.equal(r.pushed.length, 1);
  assert.equal(store.issues[0]!.external?.id, 'PAY-9');
  assert.equal(store.issues[1]!.external, undefined);
  const before = calls.length;
  await syncIssues(fetcher, target, store);
  const added = calls.slice(before);
  assert.ok(added.every((c) => c.startsWith('GET ')), 'a second sync only reads the ticket, it does not file again');
});

test('sync: a tracker error is reported, not thrown', async () => {
  const fetcher: Fetcher = async () => ({ status: 500, json: async () => ({}) });
  const store: IssueStore = { runs: [], issues: [issue('a', { external: { tracker: 'linear', id: 'E-1', url: 'u' } })] };
  const r = await syncIssues(fetcher, { tracker: 'linear', teamId: 't', auth: { token: 'k' } }, store);
  assert.equal(r.errors.length, 1);
  assert.equal(store.issues[0]!.status, 'open');
});

function finding(dir: string, run: string, fp: string) {
  const d = join(dir, '.kaas-qa', 'findings', run);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, `${fp}.json`), JSON.stringify({ schema: 'finding.v1', id: fp, run_id: run, mode: 'api', kind: 'k', severity: 'minor', title: `T ${fp}`, fingerprint: fp, evidence_refs: [] }));
}

test('sync command: findings become issues and old ones auto-resolve', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sync-'));
  finding(dir, 'r1', 'a');
  finding(dir, 'r2', 'b');
  finding(dir, 'r3', 'b');
  finding(dir, 'r4', 'b');
  const out: string[] = [];
  const code = await sync.run({ argv: ['--resolve-after', '3', '--json'], cwd: dir, out: (l) => out.push(l), err: (l) => out.push(l) });
  assert.equal(code, 0);
  const r = JSON.parse(out.join('\n'));
  assert.equal(r.open, 1);
  assert.equal(r.resolved, 1);
  assert.equal(loadStore(dir).issues.find((i) => i.fingerprint === 'a')?.resolved_by, 'auto');
  assert.match(readFileSync(join(dir, '.kaas-qa', 'tracker', 'issues.json'), 'utf8'), /"b"/);
});

test('sync command: dry run writes nothing, bad flags fail, help prints usage', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sync-'));
  finding(dir, 'r1', 'a');
  const lines: string[] = [];
  const io = { out: (l: string) => lines.push(l), err: (l: string) => lines.push(l) };
  assert.equal(await sync.run({ argv: ['--dry-run'], cwd: dir, ...io }), 0);
  assert.equal(loadStore(dir).issues.length, 0);
  assert.equal(await sync.run({ argv: ['--resolve-after', '0'], cwd: dir, ...io }), 1);
  assert.equal(await sync.run({ argv: ['--help'], cwd: dir, ...io }), 0);
  assert.match(lines.join('\n'), /usage: kaas-qa sync/);
  assert.equal(syncTool.name, 'sync');
});
