// WQ4 GitHub poster: run results as one PR comment, replayed against recorded GitHub API responses.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { RunV1 } from '../src/contracts/index.ts';
import { MARKER, postRunComment, renderRunComment } from '../src/github/index.ts';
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
