// Issues and pull requests (C4): every page and route renders from the demo and from an empty workspace,
// issues carry repro steps, evidence, severity and first and last seen, filing is a dry run until a tracker
// is set up and never shows a token, and PR verdicts come from verdict.v1 with the runs behind them.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { VerdictV1 } from '../src/contracts/index.ts';
import { createStore, route, seedDemo, type Store } from '../src/dashboard/index.ts';
import { issueView, issueViews, ticketFor } from '../src/dashboard/pages/issues-model.ts';
import { trackerConfig } from '../src/dashboard/pages/issues-file.ts';
import { evidencePageFor, flowResults, prViews } from '../src/dashboard/pages/prs-model.ts';
import { prCount, routeIssues } from '../src/dashboard/routes-issues.ts';
import { fingerprint } from '../src/integrations/bugs.ts';

const tmp = (p: string) => mkdtempSync(join(tmpdir(), `kaas-c4-${p}-`));
const demoRoot = tmp('demo');
seedDemo(demoRoot);
const demo = createStore(demoRoot);
const emptyStore = createStore(tmp('empty'));
const get = (store: Store, url: string) => {
  const r = route(store, 'GET', url);
  return { status: r.status, body: String(r.body) };
};
const text = (body: string) => body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

const PAGES = [
  '/issues',
  '/issues?status=fixed',
  '/issues?status=wont-fix',
  '/issues?status=all',
  '/issues?severity=critical',
  '/issues?status=all&severity=low',
  '/issues/issue-1',
  '/issues/issue-2',
  '/issues/issue-3',
  '/issues/issue-1/file?to=jira',
  '/issues/issue-1/file?to=linear',
  '/issues/issue-3/file?to=jira',
  '/prs',
  '/prs?verdict=fail',
  '/prs?verdict=unverified',
  '/prs?verdict=pass',
  '/prs?verdict=checking',
  '/prs/318',
  '/prs/319',
  '/prs/317',
  '/prs/316',
  '/prs/314',
  '/prs/318?repo=acme%2Fshop',
];

test('every issue and pull request page renders with one h1, main, the skip link, no script and no inline style', () => {
  for (const url of PAGES) {
    const r = get(demo, url);
    assert.equal(r.status, 200, url);
    assert.equal(r.body.match(/<h1>/g)?.length, 1, `${url}: one h1`);
    assert.match(r.body, /<main class="ui-main" id="main">/);
    assert.match(r.body, /href="#main">Skip to content</);
    assert.doesNotMatch(r.body, /<script|style="|\son[a-z]+="/i, `${url}: no script, no inline style or handler`);
  }
});

test('customer copy has no em dash and no model, token or spend words', () => {
  for (const url of PAGES) {
    const body = text(get(demo, url).body);
    assert.doesNotMatch(body, /\u2014/, `${url}: no em dash`);
    assert.doesNotMatch(body, /\b(claude|anthropic|opus|sonnet|haiku|gpt|llm|model|tokens?|spend|cost)\b/i, `${url}: no model, token or spend words`);
  }
});

test('routes: unknown ids are 404, an unknown tracker is 400, other paths are not claimed', () => {
  assert.equal(get(demo, '/issues/issue-404').status, 404);
  assert.equal(get(demo, '/issues/issue-404/file?to=jira').status, 404);
  assert.equal(get(demo, '/issues/issue-1/nope').status, 404);
  assert.equal(get(demo, '/issues/issue-1/file/x').status, 404);
  assert.equal(get(demo, '/issues/issue-1/file?to=asana').status, 400);
  assert.match(get(demo, '/issues/issue-1/file?to=asana').body, /That tracker is not supported/);
  assert.equal(get(demo, '/prs/999').status, 404);
  assert.equal(get(demo, '/prs/abc').status, 404);
  assert.equal(get(demo, '/prs/318?repo=other%2Frepo').status, 404);
  assert.equal(get(demo, '/prs/318/x').status, 404);
  assert.equal(route(demo, 'POST', '/issues/issue-1/file?to=jira').status, 405, 'filing never happens over HTTP');
  const q = new URLSearchParams();
  assert.equal(routeIssues(demo, ['runs'], q), undefined);
  assert.equal(routeIssues(demo, [], q), undefined);
  assert.equal(routeIssues(demo, ['issues', 'issue-404'], q), null);
  assert.equal(routeIssues(demo, ['issues'], q)?.section, '/issues');
  assert.equal(routeIssues(demo, ['prs'], q)?.section, '/prs');
});

test('the nav lists Pull requests with its count and marks the current section', () => {
  assert.equal(prCount(demo), 6);
  const body = get(demo, '/prs').body;
  assert.match(body, /<a href="\/prs" aria-current="page">Pull requests<span class="ui-nav-count">6<\/span>/);
  assert.match(get(demo, '/issues/issue-1').body, /<a href="\/issues" aria-current="page">Issues/);
});

test('the issue list puts open and severe first, with flow, first seen and last seen', () => {
  const body = get(demo, '/issues').body;
  assert.match(body, /data-status="fail">Critical<\/span>[\s\S]*checkout-card fails at payment/);
  assert.match(body, /issue-1 · fails at step 5/);
  assert.match(body, /First seen \(UTC\)[\s\S]*Last seen \(UTC\)/);
  assert.match(body, /26 Nov 15:00/);
  assert.match(body, /Checking now/, 'a running run that includes the case shows as checking');
  assert.doesNotMatch(body, /search-products returns nothing/, 'fixed issues are not in the open tab');
  const all = text(get(demo, '/issues?status=all').body);
  assert.ok(all.indexOf('checkout-card fails at payment') < all.indexOf('search-products returns nothing'), 'open before fixed');
  assert.match(all, /By hand/);
  const none = get(demo, '/issues?status=fixed&severity=critical').body;
  assert.match(none, /No issues match/);
  assert.match(none, /href="\/issues\?status=all">Clear filters/);
  assert.match(get(demo, '/issues?severity=bogus').body, /aria-current="true">Any/, 'an unknown severity means any');
});

test('the issue page shows plain-English repro steps with the failing step, expected, actual and the failing evidence', () => {
  const body = get(demo, '/issues/issue-1').body;
  assert.match(body, /<li class="dash-step-failed" aria-current="step"><span>Confirm the order<\/span>/);
  assert.match(body, /Expected<\/dt><dd>The order confirmation shows an order number/);
  assert.match(body, /payment request failed with status 502/);
  assert.match(body, /<img src="\/files\?run=run-0042&amp;test=checkout-card&amp;path=checkout-card-step-5\.png"/);
  assert.match(body, /TypeError: card\.validate is not a function/);
  assert.match(body, /\/api\/payments\?…/);
  assert.doesNotMatch(body, /session=redacted/, 'query strings stay hidden');
  assert.match(body, /href="\/runs\/run-0042\/cases\/checkout-card\?step=5">Open full evidence/);
  assert.match(body, /First seen<\/dt><dd>26 Nov 15:00 UTC in <a href="\/runs\/run-0042">/);
  assert.match(body, /Last seen<\/dt><dd>26 Nov 15:00 UTC/);
  assert.match(body, /Critical: The checkout flow is blocked/);
  assert.match(body, /href="\/issues\/issue-1\/file\?to=jira" data-variant="primary">File to Jira/);
  assert.match(body, /href="\/issues\/issue-1\/file\?to=linear">File to Linear/);
  assert.match(body, /Case history/);
});

test('a fixed issue names the run that fixed it, and an issue recorded by hand says so', () => {
  const fixed = get(demo, '/issues/issue-2').body;
  assert.match(fixed, /The case passed in run-0042/);
  assert.match(fixed, /Fixed in<\/dt><dd><a href="\/runs\/run-0042">/);
  const hand = get(demo, '/issues/issue-3').body;
  assert.match(hand, /No steps recorded/);
  assert.match(hand, /No evidence for this issue/);
  assert.match(hand, /Recorded by hand/);
  assert.match(hand, /data-status="">Low|class="ui-chip dash-sev">Low/);
});

test('severity: derived from the flow and the evidence, and a severity set on the issue wins', () => {
  const views = new Map(issueViews(demo).map((v) => [v.issue.id, v]));
  assert.equal(views.get('issue-1')?.severity, 'critical');
  assert.equal(views.get('issue-2')?.severity, 'high', 'search is not a critical flow, but the run reported errors');
  assert.equal(views.get('issue-3')?.severity, 'low');
  const issue = { ...demo.issues()[2]!, severity: 'critical' } as never;
  assert.equal(issueView(demo, issue).severity, 'critical');
  assert.equal(issueView(demo, issue).severityWhy, 'Set on the issue.');
  const bogus = { ...demo.issues()[2]!, severity: 'urgent' } as never;
  assert.equal(issueView(demo, bogus).severity, 'low');
});

test('first and last seen follow the runs where the case failed', () => {
  const v = issueView(demo, demo.issues()[0]!);
  assert.deepEqual(v.seen.map((s) => s.run.id), ['run-0042']);
  assert.equal(v.firstSeen, demo.run('run-0042')?.started_at);
  assert.equal(v.lastSeen, demo.run('run-0042')?.started_at);
  assert.equal(v.fixedIn, undefined, 'a pass in a run that is still going is not a fix yet');
  assert.equal(v.checking, true);
});

test('filing is a dry run without a tracker, and the preview is the Q6 ticket body with its fingerprint', () => {
  const body = get(demo, '/issues/issue-1/file?to=jira').body;
  assert.match(body, /Dry run\. Nothing was sent\./);
  assert.match(body, /site, project and tokenFile in \.kaas-qa\/trackers\.json/);
  const t = ticketFor(issueView(demo, demo.issues()[0]!));
  assert.equal(t.fingerprint, fingerprint(t.bug));
  assert.match(body, new RegExp(`kaas-fingerprint: ${t.fingerprint}`));
  assert.match(body, /## Steps to reproduce\n1\. Open the home page/);
  assert.match(body, /Set up Jira/);
  assert.doesNotMatch(body, /Input file/);
  const linear = get(demo, '/issues/issue-1/file?to=linear').body;
  assert.match(linear, /teamId and tokenFile in \.kaas-qa\/trackers\.json/);
  assert.match(linear, /File to Jira instead/);
});

test('with a tracker set up, filing hands over the input and command, and never shows the token', () => {
  const root = tmp('jira');
  seedDemo(root);
  writeFileSync(join(root, '.kaas-qa', 'jira.key'), 'very-secret-token-value\n');
  writeFileSync(join(root, '.kaas-qa', 'trackers.json'), JSON.stringify({ jira: { site: 'https://acme.atlassian.net', project: 'SHOP', tokenFile: '.kaas-qa/jira.key' } }));
  const store = createStore(root);
  const body = get(store, '/issues/issue-1/file?to=jira').body;
  assert.match(body, /Ready to file to Jira/);
  assert.match(body, /npx kaas-qa file-bug issue\.json/);
  assert.match(body, /&quot;tokenFile&quot;: &quot;\.kaas-qa\/jira\.key&quot;/);
  assert.match(body, /&quot;project&quot;: &quot;SHOP&quot;/);
  assert.doesNotMatch(body, /very-secret-token-value/);
  assert.doesNotMatch(body, /Dry run/);
  // Linear is still not set up in the same workspace.
  assert.match(get(store, '/issues/issue-1/file?to=linear').body, /Dry run/);
});

test('tracker config: a missing token file or a broken config file keeps it a dry run', () => {
  const root = tmp('trackers');
  mkdirSync(join(root, '.kaas-qa'), { recursive: true });
  assert.equal(trackerConfig(root, 'jira').ready, false);
  writeFileSync(join(root, '.kaas-qa', 'trackers.json'), '{ not json');
  assert.equal(trackerConfig(root, 'linear').ready, false);
  writeFileSync(join(root, '.kaas-qa', 'trackers.json'), JSON.stringify({ linear: { teamId: 't1', tokenFile: 'missing.token' } }));
  const c = trackerConfig(root, 'linear');
  assert.equal(c.ready, false);
  assert.deepEqual(c.missing, ['the key file missing.token']);
  writeFileSync(join(root, 'missing.token'), 'x');
  assert.equal(trackerConfig(root, 'linear').ready, true);
  assert.equal(trackerConfig(root, 'linear').input.tokenFile, 'missing.token');
});

test('the Pull requests page lists each PR with its verdict, flows, why and the run behind it', () => {
  const body = get(demo, '/prs').body;
  for (const n of [314, 315, 316, 317, 318, 319]) assert.match(body, new RegExp(`href="/prs/${n}">#${n}<`));
  const t = text(body);
  assert.ok(t.indexOf('#319') < t.indexOf('#318') && t.indexOf('#318') < t.indexOf('#314'), 'newest first');
  assert.match(body, /data-status="fail">Fail<\/span>/);
  assert.match(body, /data-status="pass">Pass<\/span>/);
  assert.match(body, /data-status="wait">Unverified<\/span>/);
  assert.match(body, /data-status="info" aria-busy="true">Checking<\/span>/);
  assert.match(body, /<li>checkout<\/li><li>login<\/li><li>search<\/li>/);
  assert.match(body, /href="\/runs\/run-0042">run-0042<\/a> <span class="ui-muted">\+1<\/span>/, 'two runs behind 318');
  assert.match(body, /No test covers the returns flow/);
  const fail = get(demo, '/prs?verdict=fail').body;
  assert.match(fail, /#318/);
  assert.doesNotMatch(fail, /#317/);
  assert.match(get(demo, '/prs?verdict=bogus').body, /aria-current="page">All/);
});

test('the PR page shows the verdict, the flows touched, how to reproduce and every run behind it', () => {
  const body = get(demo, '/prs/318').body;
  assert.match(body, /Fail: A flow this change touches is broken\./);
  assert.match(body, /User flows touched/);
  assert.match(body, /checkout<\/span><\/td><td><span class="ui-chip" data-status="fail">Failed/);
  assert.match(body, /href="\/runs\/run-0042\/cases\/checkout-card">checkout-card<\/a>/);
  assert.match(body, /<li class="dash-step-failed" aria-current="step"><span>Confirm the order/);
  assert.match(body, /npx kaas-qa run --test checkout-card/);
  assert.match(body, /src\/checkout\/pay\.ts/);
  assert.match(body, /href="\/runs\/run-0042\/cases\/checkout-card">Open evidence/);
  assert.match(body, /Runs behind the verdict[\s\S]*318a7c9[\s\S]*latest[\s\S]*run-0042[\s\S]*318e1f0[\s\S]*run-0039/);
  const checking = get(demo, '/prs/319').body;
  assert.match(checking, /Checking: Tests for this change are running now\./);
  assert.match(checking, /Run run-0043 started/);
  const pass = get(demo, '/prs/317').body;
  assert.match(pass, /Pass: Every flow this change touches passed\./);
  assert.doesNotMatch(pass, /Reproduce the failure/);
  const skipped = get(demo, '/prs/314').body;
  assert.match(skipped, /No user flow touched/);
  assert.match(skipped, /No run<\/span>/);
});

test('PR model: groups heads per PR, latest first, flow results and evidence links', () => {
  const prs = prViews(demo);
  const p318 = prs.find((p) => p.number === 318)!;
  assert.equal(p318.checks.length, 2);
  assert.equal(p318.current.run?.id, 'run-0042');
  assert.equal(prs.find((p) => p.number === 319)?.current.key, 'checking');
  const flows = flowResults(prs.find((p) => p.number === 316)!.current, demo.tests());
  assert.deepEqual(flows.map((f) => [f.flow, f.label]), [['returns', 'Unverified']]);
  assert.equal(evidencePageFor('.kaas-qa/evidence/run-0042/checkout-card.json'), '/runs/run-0042/cases/checkout-card');
  assert.equal(evidencePageFor('somewhere/else.txt'), undefined);
});

test('two repos with the same PR number are told apart by ?repo=', () => {
  const root = tmp('repos');
  seedDemo(root);
  const v = JSON.parse(readFileSync(join(root, '.kaas-qa', 'verdicts', 'pr-317.json'), 'utf8')) as VerdictV1;
  v.pr.repo = 'acme/api';
  writeFileSync(join(root, '.kaas-qa', 'verdicts', 'pr-317-api.json'), JSON.stringify(v));
  const store = createStore(root);
  assert.match(get(store, '/prs').body, /href="\/prs\/317\?repo=acme%2Fapi"/);
  assert.match(get(store, '/prs/317?repo=acme%2Fapi').body, /acme\/api/);
});

test('empty workspace: issues and pull requests show their empty states and next step', () => {
  const issues = get(emptyStore, '/issues').body;
  assert.match(issues, /No open issues/);
  assert.match(issues, /Nothing has failed yet/);
  assert.doesNotMatch(issues, /ui-stat/, 'no zero stats on an empty workspace');
  const prs = get(emptyStore, '/prs').body;
  assert.match(prs, /No pull requests yet/);
  assert.match(prs, /Run kaas-qa pr in CI/);
  assert.equal(get(emptyStore, '/prs/318').status, 404);
  assert.equal(get(emptyStore, '/issues/issue-1').status, 404);
});

test('hostile values in issues and verdicts render as text', () => {
  const root = tmp('xss');
  mkdirSync(join(root, '.kaas-qa', 'verdicts'), { recursive: true });
  writeFileSync(
    join(root, '.kaas-qa', 'issues.json'),
    JSON.stringify([{ id: 'issue-1', title: '<img src=x onerror=alert(1)>', status: 'open', summary: '"><b>x', comments: ['<script>'], created_at: '2026-11-26T09:00:00Z' }]),
  );
  const v: VerdictV1 = {
    schema: 'verdict.v1', run_id: '', pr: { repo: 'a/b', number: 7, head_sha: 'abcdef1', base_sha: 'abcdef2' }, verdict: 'fail',
    affected_flows: ['<svg onload=1>'], reasons: [{ flow: '<svg onload=1>', message: '<iframe>' }], evidence_refs: [],
    for_agent: { summary: '<b>s</b>', repro_steps: ['<i>step</i>'], failing_tests: [], actual: '<u>a</u>' },
  };
  writeFileSync(join(root, '.kaas-qa', 'verdicts', 'pr-7.json'), JSON.stringify(v));
  const store = createStore(root);
  for (const url of ['/issues', '/issues/issue-1', '/issues/issue-1/file?to=jira', '/prs', '/prs/7']) {
    const body = get(store, url).body;
    assert.equal(get(store, url).status, 200, url);
    assert.doesNotMatch(body, /<img src=x|<svg onload|<iframe>|<script>|<b>s<\/b>|<i>step|<u>a/, url);
  }
});

test('the C4 screenshots are committed for every screen in light and dark at 1440', () => {
  const dir = new URL('../docs/screens/c4/', import.meta.url);
  const files = new Set(readdirSync(dir));
  for (const name of ['issues', 'issue', 'issue-file-jira-dry-run', 'issue-file-jira-ready', 'prs', 'pr-fail', 'pr-checking', 'issues-empty', 'prs-empty']) {
    for (const scheme of ['light', 'dark']) assert.ok(files.has(`${name}-1440-${scheme}.png`), `${name} ${scheme}`);
  }
});
