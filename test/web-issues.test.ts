// B04 Issues page: GET /api/v1/issues-board over a real lifecycle store and findings on disk, the pure page view
// model, and the page source keeping to the CSP. Runs without a browser; web.yml builds the page.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { FindingV1 } from '../src/contracts/index.ts';
import { routeApi } from '../src/dashboard/api/index.ts';
import { buildBoard } from '../src/dashboard/api/routes/issues-board.ts';
import { createStore } from '../src/dashboard/index.ts';
import { writeFindings } from '../src/modes/index.ts';
import { ingestRun, saveStore, setStatus, type IssueStore } from '../src/tracker/index.ts';
import { dedupeLine, rowOf, rowsFor, safeUrl, syncLines, tabFromHash, TABS, type Board } from '../web/src/components/issues/view.ts';

const finding = (fp: string, run: string, over: Partial<FindingV1> = {}): FindingV1 => ({
  schema: 'finding.v1',
  id: `${fp}-${run}`,
  run_id: run,
  mode: 'api',
  kind: 'server-error',
  severity: 'major',
  title: `Problem ${fp}`,
  fingerprint: fp,
  evidence_refs: [`ev/${run}/${fp}.json`],
  ...over,
});

/** A workspace with three runs: `dup` shows up in every run, `gone` once, `crit` twice, `quiet` is ignored. */
function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'kaas-web-issues-'));
  const runs: Record<string, FindingV1[]> = {
    'run-1': [finding('dup', 'run-1'), finding('gone', 'run-1', { severity: 'minor' }), finding('quiet', 'run-1', { severity: 'info' })],
    'run-2': [finding('dup', 'run-2'), finding('crit', 'run-2', { severity: 'critical' })],
    'run-3': [finding('dup', 'run-3'), finding('crit', 'run-3', { severity: 'critical' })],
  };
  let store: IssueStore = { issues: [], runs: [] };
  for (const [id, fs] of Object.entries(runs)) {
    writeFindings(root, fs);
    store = ingestRun(store, id, fs, 2);
  }
  setStatus(store, 'quiet', 'ignored');
  const dup = store.issues.find((i) => i.fingerprint === 'dup')!;
  dup.external = { tracker: 'jira', id: 'QA-7', url: 'https://acme.atlassian.net/browse/QA-7' };
  const crit = store.issues.find((i) => i.fingerprint === 'crit')!;
  crit.external = { tracker: 'linear', id: 'ENG-3', url: 'javascript:alert(1)' };
  saveStore(root, store);
  return { root, store };
}

test('issues-board counts each status, folds duplicate findings and reports sync per tracker', async () => {
  const { root } = workspace();
  const reply = await routeApi(createStore(root), 'GET', '/api/v1/issues-board');
  assert.equal(reply.status, 200);
  const b = reply.body as Board;
  // gone: seen in run-1, missed run-2 and run-3 with resolveAfter 2, so it resolved itself.
  assert.deepEqual(b.counts, { open: 2, resolved: 1, ignored: 1 });
  assert.deepEqual(b.dedupe, { findings: 7, issues: 4, folded: 3 });
  const dup = b.issues.find((i) => i.fingerprint === 'dup')!;
  assert.equal(dup.occurrences, 3);
  assert.equal(dup.runs, 3);
  assert.equal(dup.evidence, 3);
  assert.deepEqual(b.sync, {
    trackers: [
      { tracker: 'jira', linked: 1, open: 1, closed_upstream: 0 },
      { tracker: 'linear', linked: 1, open: 1, closed_upstream: 0 },
    ],
    unfiled: 0,
  });
  assert.deepEqual(
    b.issues.map((i) => i.fingerprint),
    ['crit', 'dup', 'gone', 'quiet'],
    'severity first, then the most duplicated',
  );
});

test('issues-board narrows by status and refuses an unknown one', async () => {
  const store = createStore(workspace().root);
  const open = (await routeApi(store, 'GET', '/api/v1/issues-board?status=open')).body as Board;
  assert.deepEqual(open.issues.map((i) => i.fingerprint), ['crit', 'dup']);
  assert.deepEqual(open.counts, { open: 2, resolved: 1, ignored: 1 }, 'counts stay whole so every tab shows its number');
  const ignored = (await routeApi(store, 'GET', '/api/v1/issues-board?status=ignored')).body as Board;
  assert.deepEqual(ignored.issues.map((i) => i.fingerprint), ['quiet']);
  const bad = await routeApi(store, 'GET', '/api/v1/issues-board?status=fixed');
  assert.equal(bad.status, 400);
});

test('issues-board answers an empty board when there is no lifecycle store yet', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kaas-web-issues-empty-'));
  const b = (await routeApi(createStore(root), 'GET', '/api/v1/issues-board')).body as Board;
  assert.deepEqual(b, { counts: { open: 0, resolved: 0, ignored: 0 }, dedupe: { findings: 0, issues: 0, folded: 0 }, sync: { trackers: [], unfiled: 0 }, issues: [] });
});

test('buildBoard counts an open issue with no ticket as unfiled and a tracker close as closed upstream', () => {
  const { store } = workspace();
  const gone = store.issues.find((i) => i.fingerprint === 'gone')!;
  gone.external = { tracker: 'jira', id: 'QA-1', url: 'https://acme.atlassian.net/browse/QA-1' };
  gone.resolved_by = 'tracker';
  delete store.issues.find((i) => i.fingerprint === 'crit')!.external;
  const b = buildBoard(store, []);
  assert.deepEqual(b.sync, { trackers: [{ tracker: 'jira', linked: 2, open: 1, closed_upstream: 1 }], unfiled: 1 });
  // With the findings pruned, each issue still stands for the one finding that opened it.
  assert.deepEqual(b.dedupe, { findings: 4, issues: 4, folded: 0 });
});

test('the view model: tabs, rows, the dedupe line and the sync lines read in plain words', () => {
  const { store } = workspace();
  const board: Board = buildBoard(store, readAll());
  assert.deepEqual(TABS.map((t) => t.id), ['open', 'resolved', 'ignored']);
  assert.equal(tabFromHash('#resolved'), 'resolved');
  assert.equal(tabFromHash('#ignored'), 'ignored');
  assert.equal(tabFromHash('#nope'), 'open');
  assert.equal(tabFromHash(''), 'open');
  assert.deepEqual(rowsFor(board, 'open').map((r) => r.fingerprint), ['crit', 'dup']);
  assert.deepEqual(rowsFor(board, 'resolved').map((r) => r.state), ['Resolved after clean runs']);
  const dup = rowsFor(board, 'open').find((r) => r.fingerprint === 'dup')!;
  assert.equal(dup.seen, 'Seen 3 times in 3 runs');
  assert.equal(dup.deduped, true);
  assert.equal(dup.where, 'api / server-error');
  assert.deepEqual(dup.ticket, { label: 'Jira QA-7', href: 'https://acme.atlassian.net/browse/QA-7' });
  const crit = rowsFor(board, 'open').find((r) => r.fingerprint === 'crit')!;
  assert.deepEqual(crit.ticket, { label: 'Linear ENG-3' }, 'a javascript: ticket url never becomes a link');
  assert.equal(rowsFor(board, 'ignored')[0]!.deduped, false);
  assert.equal(dedupeLine(board), '7 findings folded into 4 issues (3 duplicates)');
  assert.deepEqual(syncLines(board), ['Jira: 1 ticket linked, 1 open, 0 closed there', 'Linear: 1 ticket linked, 1 open, 0 closed there']);
});

test('the view model: no tracker, unfiled issues and a missing streak', () => {
  const board: Board = {
    counts: { open: 1, resolved: 0, ignored: 0 },
    dedupe: { findings: 1, issues: 1, folded: 0 },
    sync: { trackers: [], unfiled: 1 },
    issues: [],
  };
  assert.deepEqual(syncLines(board), ['No tracker linked. Run kaas-qa sync with a tracker config to file open issues.', '1 open issue not filed yet; the next sync files it.']);
  assert.equal(dedupeLine(board), '1 finding folded into 1 issue (0 duplicates)');
  const row = rowOf({
    fingerprint: 'x', title: 'X', mode: 'web', kind: 'flow', severity: 'minor', status: 'open',
    first_run: 'r1', last_seen_run: 'r2', missed_runs: 1, occurrences: 1, runs: 1, evidence: 0,
  });
  assert.equal(row.state, 'Missing for 1 run, last seen in r2');
  assert.equal(row.seen, 'Seen 1 time in 1 run');
  assert.equal(row.ticket, undefined);
  assert.equal(safeUrl('https://linear.app/a/issue/ENG-1'), 'https://linear.app/a/issue/ENG-1');
  assert.equal(safeUrl('data:text/html,hi'), undefined);
  assert.equal(safeUrl('not a url'), undefined);
});

test('the page is the Issues nav item, keeps to the CSP and builds rows with textContent only', () => {
  const page = readFileSync('web/src/pages/issues/index.astro', 'utf8');
  assert.match(page, /export const nav = \{ label: 'Issues', order: 40, icon: 'alert' \}/);
  assert.match(page, /<script src="\.\.\/\.\.\/components\/issues\/client\.ts"><\/script>/);
  assert.match(page, /role="tablist"/);
  for (const t of TABS) assert.ok(page.includes('data-tab={t.id}') && page.includes('data-count={t.id}'), t.id);
  const client = readFileSync('web/src/components/issues/client.ts', 'utf8');
  assert.match(client, /getJson<Board>\('issues-board'\)/);
  assert.doesNotMatch(client, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});

let cached: FindingV1[] | undefined;
function readAll(): FindingV1[] {
  // The same seven findings workspace() writes, without touching disk again.
  cached ??= [
    ['dup', 'run-1'], ['gone', 'run-1'], ['quiet', 'run-1'],
    ['dup', 'run-2'], ['crit', 'run-2'],
    ['dup', 'run-3'], ['crit', 'run-3'],
  ].map(([fp, run]) => finding(fp!, run!));
  return cached;
}
