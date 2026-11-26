import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  adfToText, bugBody, cleanText, criteriaToChecks, detectPreviewUrl, fetchIssueText, fileBug, findIssueRef, fingerprint,
  loadChecks, parseCriteria, parseMention, replyFor, type BugReport, type Fetcher,
} from '../src/integrations/index.ts';

const fx = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/integrations/${name}.json`, import.meta.url), 'utf8'));

/** A recorded fetcher: answers by the first route whose matcher hits, and logs every call. */
function recorded(routes: Array<[RegExp, unknown]>) {
  const calls: Array<{ url: string; body: string }> = [];
  const fetcher: Fetcher = async (url, init) => {
    const body = init?.body ?? '';
    calls.push({ url, body });
    const key = `${url} ${body}`;
    for (const [re, payload] of routes) if (re.test(key)) return { status: 200, json: async () => payload };
    return { status: 404, json: async () => ({}) };
  };
  return { fetcher, calls };
}

test('preview: deployment status wins, then newest bot comment', () => {
  assert.deepEqual(detectPreviewUrl({ statuses: fx('deployment-statuses'), comments: fx('comments') }), {
    url: 'https://acme-web-git-feat-login-acme.vercel.app',
    source: 'deployment-status',
  });
  assert.deepEqual(detectPreviewUrl({ comments: fx('comments') }), { url: 'https://acme-web-new.vercel.app', source: 'vercel-comment' });
  assert.deepEqual(detectPreviewUrl({ comments: fx('netlify-comments') }), { url: 'https://deploy-preview-42--acme.netlify.app', source: 'netlify-comment' });
  assert.equal(detectPreviewUrl({ statuses: [{ state: 'failure', environment_url: 'https://x.vercel.app' }], comments: [] }), undefined);
  assert.equal(detectPreviewUrl({ statuses: [{ state: 'success', environment_url: 'http://insecure.example' }] }), undefined);
});

test('criteria: find the linked issue', () => {
  assert.deepEqual(findIssueRef('Closes #12', 'acme/web'), { tracker: 'github', id: 'acme/web#12', site: 'acme/web' });
  assert.equal(findIssueRef('see https://linear.app/acme/issue/ENG-5/title', 'a/b')?.id, 'ENG-5');
  assert.deepEqual(findIssueRef('https://acme.atlassian.net/browse/PAY-7', 'a/b'), { tracker: 'jira', id: 'PAY-7', site: 'https://acme.atlassian.net' });
  assert.equal(findIssueRef('nothing here', 'a/b'), undefined);
});

test('criteria: parse the section and fall back to task lists', () => {
  const gh = (fx('github-issue') as { body: string }).body;
  assert.deepEqual(parseCriteria(gh), ['Valid login lands on the dashboard', 'Wrong password shows an error']);
  assert.deepEqual(parseCriteria('Todo\n- [ ] one\n- [x] two\n- plain'), ['one', 'two']);
  assert.deepEqual(parseCriteria('no list'), []);
});

test('criteria: GitHub, Linear and Jira issues become checks', async () => {
  const { fetcher, calls } = recorded([
    [/api\.github\.com\/repos\/acme\/web\/issues\/12/, fx('github-issue')],
    [/api\.linear\.app/, fx('linear-issue')],
    [/atlassian\.net\/rest\/api\/3\/issue\/PAY-7/, fx('jira-issue')],
  ]);
  const auth = { github: { token: 't' }, linear: { token: 't' }, jira: { token: 't', email: 'a@b.c' } };
  const gh = await loadChecks(fetcher, 'Closes #12', 'acme/web', auth);
  assert.deepEqual(gh.map((c) => c.title), ['Valid login lands on the dashboard', 'Wrong password shows an error']);
  assert.equal(gh[0]?.id, 'acme/web#12#ac1');
  const li = await loadChecks(fetcher, 'https://linear.app/acme/issue/ENG-5/x', 'acme/web', auth);
  assert.deepEqual(li.map((c) => c.title), ['Export button is visible', 'CSV downloads']);
  const ji = await loadChecks(fetcher, 'https://acme.atlassian.net/browse/PAY-7', 'acme/web', auth);
  assert.deepEqual(ji.map((c) => c.title), ['Refund shows in history', 'Email is sent']);
  assert.match(calls[2]?.url ?? '', /PAY-7/);
  assert.deepEqual(await loadChecks(fetcher, 'Closes #12', 'acme/web', {}), []);
  assert.deepEqual(criteriaToChecks([], { tracker: 'github', id: 'x#1' }), []);
  assert.match(adfToText((fx('jira-issue') as any).fields.description), /- Email is sent/);
});

test('criteria: a failed fetch throws without leaking the URL', async () => {
  const { fetcher } = recorded([]);
  await assert.rejects(fetchIssueText(fetcher, { tracker: 'github', id: 'a/b#1' }, { token: 'secret' }), (e: Error) => e.message === 'request failed with status 404');
});

test('mention: commands, help, unknown, bots', () => {
  assert.deepEqual(parseMention('@kaas-qa deep checkout, login'), { kind: 'deep-run', flows: ['checkout', 'login'] });
  assert.deepEqual(parseMention('thanks!\n@kaas-qa rerun'), { kind: 'rerun' });
  assert.deepEqual(parseMention('@kaas-qa'), { kind: 'help' });
  assert.deepEqual(parseMention('@kaas-qa dance'), { kind: 'unknown', text: 'dance' });
  assert.equal(parseMention('no mention'), undefined);
  assert.equal(parseMention('email me@kaas-qa.dev'), undefined);
  assert.equal(parseMention('@kaas-qa deep', 'kaas-qa[bot]'), undefined);
  assert.match(replyFor({ kind: 'deep-run', flows: ['a'] }), /a\./);
  assert.match(replyFor({ kind: 'unknown', text: 'x' }), /help/);
});

const bug: BugReport = {
  flow: 'checkout',
  title: 'Checkout fails on pay',
  repro_steps: ['Open the cart', 'Press Pay'],
  expected: 'Order 12 is confirmed',
  actual: 'Error banner\n    at pay (/srv/app/pay.js:10:5)',
  evidence_links: ['https://evidence.example/run/1'],
};

test('bugs: fingerprint ignores digits and case, and body drops stack frames', () => {
  assert.equal(fingerprint(bug), fingerprint({ ...bug, expected: 'ORDER 99 is confirmed' }));
  assert.notEqual(fingerprint(bug), fingerprint({ ...bug, flow: 'login' }));
  assert.equal(cleanText(bug.actual), 'Error banner');
  const body = bugBody(bug, 'abc');
  assert.match(body, /1\. Open the cart/);
  assert.match(body, /https:\/\/evidence\.example\/run\/1/);
  assert.doesNotMatch(body, /pay\.js/);
});

test('bugs: Jira files once, then dedupes', async () => {
  const target = { tracker: 'jira', site: 'https://acme.atlassian.net', project: 'PAY', auth: { token: 't', email: 'a@b.c' } } as const;
  const fresh = recorded([[/search\/jql/, fx('jira-search-empty')], [/rest\/api\/3\/issue /, fx('jira-create')]]);
  const made = await fileBug(fresh.fetcher, target, bug);
  assert.deepEqual([made.id, made.duplicate, made.url], ['PAY-8', false, 'https://acme.atlassian.net/browse/PAY-8']);
  assert.match(fresh.calls[0]?.body ?? '', new RegExp(made.fingerprint));
  assert.match(fresh.calls[1]?.body ?? '', /"summary":"Checkout fails on pay"/);
  const dup = recorded([[/search\/jql/, fx('jira-search-hit')]]);
  const again = await fileBug(dup.fetcher, target, bug);
  assert.deepEqual([again.id, again.duplicate], ['PAY-7', true]);
  assert.equal(dup.calls.length, 1);
});

test('bugs: Linear files once, then dedupes', async () => {
  const target = { tracker: 'linear', teamId: 'team-1', auth: { token: 't' } } as const;
  const fresh = recorded([[/issueCreate/, fx('linear-create')], [/issues\(first/, fx('linear-search-empty')]]);
  const made = await fileBug(fresh.fetcher, target, bug);
  assert.deepEqual([made.id, made.duplicate], ['ENG-10', false]);
  const dup = recorded([[/issues\(first/, fx('linear-search-hit')]]);
  const again = await fileBug(dup.fetcher, target, bug);
  assert.deepEqual([again.id, again.duplicate], ['ENG-9', true]);
  assert.equal(dup.calls.length, 1);
});
