// Q5 golden tests: a diff maps to flows, docs-only skips, a failing flow yields fail with repro steps,
// results post as a check run, and the `pr` command works end to end on a real git diff.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import prCommand from '../src/cli/commands/pr.ts';
import { init } from '../src/cli/ops/init.ts';
import evidenceGet from '../src/mcp/tools/evidence-get.ts';
import prTool from '../src/mcp/tools/pr.ts';
import { setWorkspace } from '../src/mcp/workspace.ts';
import { validate, type EvidenceV1, type KnowledgeV1, type RunV1, type TestV1 } from '../src/contracts/index.ts';
import { buildVerdict, classifyDiff, mapDiffToFlows, postGithubCheck, postGitlabStatus } from '../src/pr/index.ts';

const checkoutTest: TestV1 = {
  schema: 'test.v1', id: 'checkout-guest', title: 'A guest can buy one item', flow: 'checkout',
  source: 'qa/tests/checkout-guest.json', preconditions: [],
  steps: [{ text: 'Open the home page' }, { text: 'Add the first item to the cart' }, { text: 'Pay with the test card' }],
  expectations: ['The order confirmation page shows an order number'], tags: ['smoke'], data_refs: [],
};
const loginTest: TestV1 = { ...checkoutTest, id: 'login-admin', title: 'Admin can sign in', flow: 'login', source: 'qa/tests/login-admin.json', tags: ['auth'] };
const knowledge: KnowledgeV1 = {
  schema: 'knowledge.v1', app: 'shop', generated_at: '2026-11-26T19:00:00Z',
  routes: [{ id: 'cart', path: '/cart' }, { id: 'checkout', path: '/checkout' }, { id: 'login', path: '/login' }],
  features: [{ id: 'checkout', name: 'Checkout', routes: ['cart', 'checkout'] }], logins: [], edges: [],
};
const pr = { repo: 'acme/shop', number: 42, head_sha: 'a1b2c3d', base_sha: '9f8e7d6' };
const run = (status: 'passed' | 'failed' | 'error', id = 'checkout-guest'): RunV1 => ({
  schema: 'run.v1', id: 'run-1', trigger: 'pr', target_url: 'https://preview.example', commit: 'a1b2c3d',
  cache_mode: 'replay', started_at: '2026-11-26T19:00:00Z', cases: [{ test_id: id, status, evidence_ref: `evidence/${id}.json` }],
});
const evidence: EvidenceV1 = {
  schema: 'evidence.v1', run_id: 'run-1', test_id: 'checkout-guest',
  steps: [
    { index: 0, text: 'Open the home page', started_at: '2026-11-26T19:00:00Z', duration_ms: 5, console: [], network: [] },
    { index: 2, text: 'Pay with the test card', started_at: '2026-11-26T19:00:01Z', duration_ms: 9, console: [],
      network: [{ method: 'POST', url: 'https://shop.example/api/pay?card=1', status: 500, redacted: true }] },
  ],
};

test('a diff touching checkout maps to the checkout flow only', () => {
  const m = mapDiffToFlows(['src/app/checkout/PaymentForm.tsx'], knowledge, [checkoutTest, loginTest]);
  assert.deepEqual(m.flows, ['checkout']);
  assert.deepEqual(m.tests, ['checkout-guest']);
  assert.deepEqual(m.routes, ['/cart', '/checkout']);
});

test('docs-only and test-only diffs skip with a reason', () => {
  for (const files of [['README.md', 'docs/guide.md'], ['test/a.test.ts', 'qa/tests/x.json']]) {
    const { verdict } = buildVerdict({ pr, runId: 'r', files, tests: [checkoutTest], knowledge });
    assert.equal(verdict.verdict, 'skipped');
    assert.match(verdict.reasons[0]!.message, /no flow is affected/);
    assert.deepEqual(validate('verdict.v1', verdict), []);
  }
  assert.equal(classifyDiff(['README.md', 'docs/guide.md']), 'docs');
  assert.equal(classifyDiff(['test/a.test.ts']), 'tests');
  assert.equal(buildVerdict({ pr, runId: 'r', files: ['README.md'], tests: [] }).verdict.reasons[0]!.message, 'Only documentation changed, so no flow is affected.');
  assert.equal(classifyDiff([]), 'empty');
  assert.equal(classifyDiff(['src/app.ts', 'README.md']), 'code');
});

test('a failing flow yields fail with repro steps, failing step and evidence', () => {
  const { verdict } = buildVerdict({
    pr, runId: 'r', files: ['src/app/checkout/PaymentForm.tsx'], tests: [checkoutTest, loginTest], knowledge,
    run: run('failed'), evidence: { 'checkout-guest': evidence },
  });
  assert.equal(verdict.verdict, 'fail');
  assert.deepEqual(validate('verdict.v1', verdict), []);
  assert.deepEqual(verdict.for_agent.repro_steps, ['Open the home page', 'Add the first item to the cart', 'Pay with the test card']);
  assert.equal(verdict.for_agent.failing_step, 'Pay with the test card');
  assert.equal(verdict.for_agent.actual, 'POST /api/pay returned 500');
  assert.equal(verdict.for_agent.expected, 'The order confirmation page shows an order number');
  assert.deepEqual(verdict.for_agent.failing_tests, ['checkout-guest']);
  assert.deepEqual(verdict.evidence_refs, ['evidence/checkout-guest.json']);
  assert.deepEqual(verdict.for_agent.suspected_files, ['src/app/checkout/PaymentForm.tsx']);
  assert.ok(!JSON.stringify(verdict).includes('shop.example'), 'no hostnames in the verdict');
});

test('pass, and honest unverified when evidence is missing', () => {
  const files = ['src/app/checkout/PaymentForm.tsx'];
  const input = { pr, runId: 'r', files, tests: [checkoutTest], knowledge };
  assert.equal(buildVerdict({ ...input, run: run('passed') }).verdict.verdict, 'pass');
  assert.equal(buildVerdict(input).verdict.verdict, 'unverified');
  assert.equal(buildVerdict({ ...input, run: run('error') }).verdict.verdict, 'unverified');
  const uncovered = buildVerdict({ ...input, files: ['src/app/settings/Theme.tsx'] }).verdict;
  assert.equal(uncovered.verdict, 'unverified');
  assert.match(uncovered.reasons[0]!.message, /No test covers/);
});

test('posts a GitHub check run and a GitLab status', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fake = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response('{}', { status: 201 });
  }) as unknown as typeof fetch;
  const { verdict } = buildVerdict({ pr, runId: 'r', files: ['README.md'], tests: [] });
  await postGithubCheck(verdict, { token: 't', fetch: fake });
  await postGitlabStatus({ ...verdict, verdict: 'fail' }, { token: 't', projectId: 'a/b', fetch: fake });
  assert.equal(calls[0]!.url, 'https://api.github.com/repos/acme/shop/check-runs');
  const body = JSON.parse(String(calls[0]!.init.body));
  assert.equal(body.conclusion, 'skipped');
  assert.equal(body.head_sha, 'a1b2c3d');
  assert.equal(calls[1]!.url, 'https://gitlab.com/api/v4/projects/a%2Fb/statuses/a1b2c3d');
  assert.equal(JSON.parse(String(calls[1]!.init.body)).state, 'failed');
  const bad = (async () => new Response('no', { status: 403 })) as unknown as typeof fetch;
  await assert.rejects(postGithubCheck(verdict, { token: 't', fetch: bad }), /HTTP 403/);
});

test('kaas-qa pr reads a real git diff and writes verdict.v1', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kaas-pr-'));
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir, encoding: 'utf8' });
  const put = (p: string, c: string) => {
    mkdirSync(join(dir, p, '..'), { recursive: true });
    writeFileSync(join(dir, p), c);
  };
  git('init', '-q', '-b', 'main');
  put('README.md', 'hi');
  put('qa/tests/checkout-guest.json', JSON.stringify(checkoutTest));
  put('qa/knowledge.json', JSON.stringify(knowledge));
  put('qa/run.json', JSON.stringify(run('failed')));
  put('evidence/checkout-guest.json', JSON.stringify(evidence));
  git('add', '.'); git('commit', '-q', '-m', 'base');
  git('checkout', '-q', '-b', 'feat');
  put('src/checkout/pay.ts', 'x');
  git('add', '.'); git('commit', '-q', '-m', 'change');

  const lines: string[] = [];
  const base = ['--base', 'main', '--head', 'feat', '--url', 'https://preview.example', '--repo', 'acme/shop', '--number', '7'];
  const code = await prCommand.run({
    argv: [...base, '--knowledge', 'qa/knowledge.json', '--run', 'qa/run.json'],
    cwd: dir, out: (l) => lines.push(l), err: (l) => lines.push(l),
  });
  assert.equal(code, 1, lines.join('\n'));
  const v = JSON.parse(readFileSync(join(dir, '.kaas/verdict.json'), 'utf8'));
  assert.deepEqual(validate('verdict.v1', v), []);
  assert.equal(v.verdict, 'fail');
  assert.equal(v.for_agent.failing_step, 'Pay with the test card');

  assert.equal(await prCommand.run({ argv: base.slice(0, 2), cwd: dir, out: () => {}, err: (l) => lines.push(l) }), 1);
});

test('pr, from the shell or over MCP, reads what init and run write, with no path flags', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kaas-pr-defaults-'));
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir, encoding: 'utf8' });
  const put = (p: string, c: string) => {
    mkdirSync(join(dir, p, '..'), { recursive: true });
    writeFileSync(join(dir, p), c);
  };
  git('init', '-q', '-b', 'main');
  init({ cwd: dir, packs: [] });
  git('add', 'qa', 'kaas-qa.config.json'); git('commit', '-q', '-m', 'base');
  git('checkout', '-q', '-b', 'feat');
  put('src/home/hero.ts', 'x');
  git('add', 'src'); git('commit', '-q', '-m', 'change');
  const ref = '.kaas-qa/evidence/run-0001/home-loads/index.json';
  const record = (id: string, at: string, status: 'passed' | 'failed') => JSON.stringify({
    schema: 'run.v1', id, trigger: 'manual', target_url: 'https://preview.example', commit: 'a1b2c3d', cache_mode: 'live', started_at: at,
    cases: [{ test_id: 'home-loads', status, duration_ms: 1, cache_hit: false, ...(status === 'failed' ? { evidence_ref: ref } : {}) }],
  });
  // The id that sorts last is the older run: newest means started last.
  put('.kaas-qa/runs/run-9999.json', record('run-9999', '2026-11-01T00:00:00Z', 'passed'));
  put('.kaas-qa/runs/run-0001.json', record('run-0001', '2026-12-01T00:00:00Z', 'failed'));
  put(ref, JSON.stringify({
    schema: 'evidence.v1', run_id: 'run-0001', test_id: 'home-loads',
    steps: [{ index: 0, text: 'Open the home page', started_at: '2026-12-01T00:00:00Z', duration_ms: 1, console: [], network: [{ method: 'GET', url: 'https://preview.example/api/home', redacted: true }] }],
  }));

  const flags = { base: 'main', head: 'feat', url: 'https://preview.example', repo: 'acme/shop' };
  const lines: string[] = [];
  const code = await prCommand.run({
    argv: [...Object.entries(flags).flatMap(([k, v]) => [`--${k}`, v]), '--number', '7'],
    cwd: dir, out: (l) => lines.push(l), err: (l) => lines.push(l),
  });
  assert.equal(code, 1, lines.join('\n'));
  const fromShell = JSON.parse(readFileSync(join(dir, '.kaas/verdict.json'), 'utf8'));
  assert.equal(fromShell.verdict, 'fail');
  assert.deepEqual(fromShell.evidence_refs, [ref]);
  assert.equal(fromShell.for_agent.failing_step, 'Open the home page');
  assert.match(fromShell.for_agent.actual, /\/api\/home got no response/);

  setWorkspace(dir);
  try {
    const fromMcp = (await prTool.handler({ ...flags, number: 7 })) as { verdict: string; evidence_refs: string[] };
    assert.equal(fromMcp.verdict, 'fail');
    assert.deepEqual(fromMcp.evidence_refs, [ref]);
    const seen = (await evidenceGet.handler({ run_id: 'run-0001', test_id: 'home-loads' })) as { steps: { failed_requests: string[] }[] };
    assert.deepEqual(seen.steps[0]?.failed_requests, ['GET https://preview.example/api/home no response']);
    const older = (await prTool.handler({ ...flags, number: 7, run: 'run-9999' })) as { verdict: string };
    assert.equal(older.verdict, 'pass');
    await assert.rejects(async () => prTool.handler({ ...flags, number: 7, run: '../../x' }), /not a valid id/);
  } finally {
    setWorkspace(process.cwd());
  }
});

// A12: the check title is the outcome, and runPr posts check, checklist and label.
import { checkTitle } from '../src/pr/index.ts';

test('check title is the outcome and the check carries it', async () => {
  const { verdict } = buildVerdict({ pr, runId: 'r', files: ['src/app/checkout/PaymentForm.tsx'], tests: [checkoutTest], knowledge, run: run('passed') });
  assert.equal(verdict.outcome, 'fully-verified');
  assert.equal(verdict.risk, 'high');
  assert.deepEqual(validate('verdict.v1', verdict), []);
  assert.equal(checkTitle(verdict), 'Fully verified: every affected flow passed');
  const bodies: string[] = [];
  const fake = (async (_u: string, i: { body: string }) => { bodies.push(i.body); return new Response('{}'); }) as unknown as typeof fetch;
  await postGithubCheck(verdict, { token: 't', fetch: fake });
  assert.equal(JSON.parse(bodies[0]!).output.title, 'Fully verified: every affected flow passed');
  const bug = buildVerdict({ pr, runId: 'r', files: ['src/app/checkout/PaymentForm.tsx'], tests: [checkoutTest], knowledge, run: run('failed'), evidence: { 'checkout-guest': evidence } });
  assert.equal(checkTitle(bug.verdict), 'Bugs found: an affected flow is broken');
  assert.equal(bug.checklist[0]!.status, 'failed');
});
