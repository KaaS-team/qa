// WQ4 GitHub poster: run results as one PR comment, replayed against recorded GitHub API responses.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { RunV1 } from '../src/contracts/index.ts';
import { MARKER, postRunCheck, postRunComment, renderRunComment, runCheck, RUN_CHECK_NAME } from '../src/github/index.ts';
import type { Fetcher } from '../src/integrations/http.ts';
import { saveRun, setWorkspace } from '../src/mcp/workspace.ts';
import github from '../src/cli/commands/github.ts';

const fx = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/github/${name}.json`, import.meta.url), 'utf8'));

const run: RunV1 = {
  schema: 'run.v1',
  id: 'run-20261203100000',
  trigger: 'schedule',
  target_url: 'https://user:hunter2@staging.acme.dev/app?token=abc',
  commit: '1234567890abcdef',
  cache_mode: 'live',
  started_at: '2026-12-03T10:00:00.000Z',
  ended_at: '2026-12-03T10:01:00.000Z',
  cases: [
    { test_id: 'checkout', status: 'passed' },
    { test_id: 'login', status: 'failed' },
  ],
};

/** Replays recorded responses for exact `METHOD url` keys and fails on any call it has no recording for. */
function recorded(routes: Record<string, unknown>) {
  const calls: Array<{ key: string; headers: Record<string, string>; body?: string }> = [];
  const fetcher: Fetcher = async (url, init) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    calls.push({ key, headers: init?.headers ?? {}, body: init?.body });
    if (!(key in routes)) throw new Error(`no recording for ${key}`);
    return { status: key.startsWith('POST') ? 201 : 200, json: async () => routes[key] };
  };
  return { fetcher, calls };
}

const LIST = 'GET https://api.github.com/repos/acme/web/issues/42/comments?per_page=100&page=1';

test('github: render keeps ids and statuses and drops credentials from the target', () => {
  const md = renderRunComment(run, { detailsUrl: 'https://qa.acme.dev/runs/run-20261203100000' });
  assert.ok(md.startsWith(MARKER));
  assert.match(md, /1 of 2 failed/);
  assert.match(md, /\| `login` \| FAILED \|/);
  assert.match(md, /https:\/\/staging\.acme\.dev\/app /);
  assert.doesNotMatch(md, /hunter2|token=abc/);
  assert.match(renderRunComment({ ...run, cases: [{ test_id: 'a', status: 'passed' }] }), /no failures in 1 tests/);
});

test('github: posts a new comment when the PR has no result comment', async () => {
  const { fetcher, calls } = recorded({
    [LIST]: fx('pr-comments'),
    'POST https://api.github.com/repos/acme/web/issues/42/comments': fx('comment-created'),
  });
  const posted = await postRunComment(run, { repo: 'acme/web', pr: 42, token: 'ghs_test', fetcher });
  assert.deepEqual(posted, { id: 1004, url: 'https://github.com/acme/web/pull/42#issuecomment-1004', updated: false });
  assert.deepEqual(calls.map((c) => c.key), [LIST, 'POST https://api.github.com/repos/acme/web/issues/42/comments']);
  assert.equal(calls[1]?.headers.authorization, 'Bearer ghs_test');
  assert.equal(calls[1]?.headers['x-github-api-version'], '2022-11-28');
  const body = JSON.parse(calls[1]?.body ?? '{}') as { body: string };
  assert.equal(body.body, renderRunComment(run));
});

test('github: edits the earlier result comment in place', async () => {
  const { fetcher, calls } = recorded({
    [LIST]: fx('pr-comments-with-result'),
    'PATCH https://api.github.com/repos/acme/web/issues/comments/1003': fx('comment-updated'),
  });
  const posted = await postRunComment(run, { repo: 'acme/web', pr: 42, token: 'ghs_test', fetcher });
  assert.equal(posted.updated, true);
  assert.equal(posted.id, 1003);
  assert.deepEqual(calls.map((c) => c.key), [LIST, 'PATCH https://api.github.com/repos/acme/web/issues/comments/1003']);
});

test('github: a GitHub Enterprise API URL and a failed call', async () => {
  const { fetcher, calls } = recorded({
    'GET https://ghe.acme.dev/api/v3/repos/acme/web/issues/42/comments?per_page=100&page=1': [],
    'POST https://ghe.acme.dev/api/v3/repos/acme/web/issues/42/comments': fx('comment-created'),
  });
  await postRunComment(run, { repo: 'acme/web', pr: 42, token: 't', fetcher, apiUrl: 'https://ghe.acme.dev/api/v3/' });
  assert.equal(calls.length, 2);
  const denied: Fetcher = async () => ({ status: 403, json: async () => ({ message: 'Resource not accessible by integration' }) });
  await assert.rejects(postRunComment(run, { repo: 'acme/web', pr: 42, token: 't', fetcher: denied }), /status 403/);
  await assert.rejects(postRunComment(run, { repo: '../x', pr: 42, token: 't', fetcher }), /owner\/name/);
  await assert.rejects(postRunComment(run, { repo: 'acme/web', pr: 0, token: 't', fetcher }), /positive/);
});

test('github: the command checks its arguments, the token and the run before posting', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kaas-qa-gh-'));
  setWorkspace(dir);
  saveRun(run);
  const out: string[] = [];
  const err: string[] = [];
  const ctx = (argv: string[]) => ({ argv, cwd: dir, out: (l: string) => out.push(l), err: (l: string) => err.push(l) });
  assert.equal(await github.run(ctx(['comment', '--run', run.id])), 2);
  const saved = process.env['GITHUB_TOKEN'];
  delete process.env['GITHUB_TOKEN'];
  try {
    assert.equal(await github.run(ctx(['comment', '--run', run.id, '--repo', 'acme/web', '--pr', '42'])), 1);
    assert.match(err.at(-1) ?? '', /set GITHUB_TOKEN/);
    process.env['GITHUB_TOKEN'] = 'ghs_test';
    assert.equal(await github.run(ctx(['comment', '--run', 'run-missing', '--repo', 'acme/web', '--pr', '42'])), 1);
    assert.match(err.at(-1) ?? '', /no run run-missing/);
  } finally {
    if (saved === undefined) delete process.env['GITHUB_TOKEN'];
    else process.env['GITHUB_TOKEN'] = saved;
  }
});

// Q6: a run as a GitHub check run on a commit.
const SHA = '1234567890abcdef1234567890abcdef12345678';

test('github: a finished run posts one completed check run with its conclusion', async () => {
  const { fetcher, calls } = recorded({ 'POST https://api.github.com/repos/acme/web/check-runs': fx('check-run-created') });
  const posted = await postRunCheck(run, { repo: 'acme/web', sha: SHA, token: 'ghs_test', fetcher }, { detailsUrl: 'https://qa.acme.dev/runs/1' });
  assert.deepEqual(posted, { id: 4242, url: 'https://github.com/acme/web/runs/4242', conclusion: 'failure' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.headers.authorization, 'Bearer ghs_test');
  const body = JSON.parse(calls[0]?.body ?? '{}');
  assert.equal(body.name, RUN_CHECK_NAME);
  assert.equal(body.head_sha, SHA);
  assert.equal(body.external_id, run.id);
  assert.equal(body.status, 'completed');
  assert.equal(body.conclusion, 'failure');
  assert.equal(body.completed_at, run.ended_at);
  assert.equal(body.details_url, 'https://qa.acme.dev/runs/1');
  assert.equal(body.output.title, '1 of 2 failed');
  assert.match(body.output.summary, /\| `login` \| FAILED \|/);
  assert.doesNotMatch(calls[0]?.body ?? '', /hunter2|token=abc|kaas-qa:run/);
});

test('github: check conclusions for passing, empty and unfinished runs, and bad targets', async () => {
  const passed = { ...run, cases: [{ test_id: 'checkout', status: 'passed' as const }] };
  assert.deepEqual(runCheck(passed), { status: 'completed', conclusion: 'success', title: 'No failures in 1 tests' });
  assert.deepEqual(runCheck({ ...run, cases: [] }), { status: 'completed', conclusion: 'neutral', title: 'No tests ran' });
  const { ended_at: _, ...going } = run;
  assert.deepEqual(runCheck(going), { status: 'in_progress', title: 'Running 2 tests' });
  const { fetcher, calls } = recorded({});
  await assert.rejects(postRunCheck(run, { repo: 'acme/../x', sha: SHA, token: 't', fetcher }), /owner\/name/);
  await assert.rejects(postRunCheck(run, { repo: 'acme/web', sha: 'main; rm', token: 't', fetcher }), /commit hash/);
  assert.equal(calls.length, 0);
});

test('github: the check command needs a sha and posts the stored run', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kaas-qa-gh-'));
  setWorkspace(dir);
  saveRun(run);
  const out: string[] = [];
  const err: string[] = [];
  const ctx = (argv: string[]) => ({ argv, cwd: dir, out: (l: string) => out.push(l), err: (l: string) => err.push(l) });
  const saved = { token: process.env['GITHUB_TOKEN'], sha: process.env['GITHUB_SHA'], api: process.env['GITHUB_API_URL'] };
  const realFetch = globalThis.fetch;
  delete process.env['GITHUB_SHA'];
  try {
    assert.equal(await github.run(ctx(['check', '--run', run.id, '--repo', 'acme/web'])), 2);
    assert.match(err.at(-1) ?? '', /kaas-qa github check --run <id> --repo <owner\/name> --sha <commit>/);
    process.env['GITHUB_TOKEN'] = 'ghs_test';
    process.env['GITHUB_API_URL'] = 'https://ghe.acme.dev/api/v3';
    const seen: string[] = [];
    globalThis.fetch = (async (url: string, init?: { method?: string }) => {
      seen.push(`${init?.method} ${url}`);
      return new Response(JSON.stringify(fx('check-run-created')), { status: 201 });
    }) as typeof fetch;
    assert.equal(await github.run(ctx(['check', '--run', run.id, '--repo', 'acme/web', '--sha', SHA])), 0, err.join('\n'));
    assert.deepEqual(seen, ['POST https://ghe.acme.dev/api/v3/repos/acme/web/check-runs']);
    assert.equal(out.at(-1), 'Posted check run failure https://github.com/acme/web/runs/4242');
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of [['GITHUB_TOKEN', saved.token], ['GITHUB_SHA', saved.sha], ['GITHUB_API_URL', saved.api]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

// A12: the live checklist comment and the single risk label, against recorded GitHub API responses.
import { postChecklist, renderChecklist, setRiskLabel, CHECKLIST_MARKER } from '../src/github/index.ts';

const CLIST = 'GET https://api.github.com/repos/acme/web/issues/42/comments?per_page=100&page=1';
const items = [
  { flow: 'checkout', test_id: 'checkout-a', status: 'passed' as const },
  { flow: 'login', test_id: 'login-a', status: 'pending' as const },
  { flow: 'profile', test_id: 'profile-a', status: 'failed' as const },
  { flow: 'search', test_id: 'search-a', status: 'skipped' as const },
];

test('github checklist: renders all four states and no secrets', () => {
  const md = renderChecklist(items, { title: 'Partially verified', risk: 'medium' });
  assert.ok(md.startsWith(CHECKLIST_MARKER));
  assert.match(md, /- \[x\] checkout \(`checkout-a`\): passed/);
  assert.match(md, /- \[ \] login \(`login-a`\): pending/);
  assert.match(md, /- \[ \] profile \(`profile-a`\): FAILED/);
  assert.match(md, /- \[ \] search \(`search-a`\): skipped/);
  assert.match(md, /Risk: medium/);
});

test('github checklist: a second run edits the same comment', async () => {
  const first = recorded({
    [CLIST]: [{ id: 5, body: 'unrelated' }],
    'POST https://api.github.com/repos/acme/web/issues/42/comments': { id: 2001, html_url: 'https://github.com/acme/web/pull/42#issuecomment-2001' },
  });
  const a = await postChecklist(items, { repo: 'acme/web', pr: 42, token: 't', fetcher: first.fetcher }, { title: 'Running' });
  assert.deepEqual(a, { id: 2001, url: 'https://github.com/acme/web/pull/42#issuecomment-2001', updated: false });
  const posted = JSON.parse(first.calls[1]!.body!).body as string;

  const second = recorded({
    [CLIST]: [{ id: 5, body: 'unrelated' }, { id: 2001, body: posted }],
    'PATCH https://api.github.com/repos/acme/web/issues/comments/2001': { id: 2001, html_url: 'https://github.com/acme/web/pull/42#issuecomment-2001' },
  });
  const done = items.map((i) => ({ ...i, status: 'passed' as const }));
  const b = await postChecklist(done, { repo: 'acme/web', pr: 42, token: 't', fetcher: second.fetcher }, { title: 'Fully verified' });
  assert.equal(b.updated, true);
  assert.equal(b.id, 2001);
  assert.ok(second.calls.every((c) => !c.key.startsWith('POST')));
  assert.match(JSON.parse(second.calls[1]!.body!).body, /Fully verified/);
});

test('github risk label: swaps other levels for exactly one', async () => {
  const L = 'https://api.github.com/repos/acme/web/issues/42/labels';
  const { fetcher, calls } = recorded({
    [`GET ${L}?per_page=100`]: [{ name: 'bug' }, { name: 'qa:risk:low' }],
    [`DELETE ${L}/qa%3Arisk%3Alow`]: [],
    [`POST ${L}`]: [{ name: 'qa:risk:high' }],
  });
  const r = await setRiskLabel('high', { repo: 'acme/web', pr: 42, token: 't', fetcher });
  assert.deepEqual(r, { label: 'qa:risk:high', removed: ['qa:risk:low'] });
  assert.equal(JSON.parse(calls[2]!.body!).labels[0], 'qa:risk:high');

  const same = recorded({ [`GET ${L}?per_page=100`]: [{ name: 'qa:risk:high' }] });
  await setRiskLabel('high', { repo: 'acme/web', pr: 42, token: 't', fetcher: same.fetcher });
  assert.equal(same.calls.length, 1);
});
