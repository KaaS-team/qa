/**
 * A sample workspace for the dashboard: tests, runs, evidence with screenshots, issues, verdicts,
 * a knowledge graph, schedules, users and a hash-chained audit log. Used by `kaas-qa dashboard --demo`,
 * the tests and the screenshots. Every record validates against its contract.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import type { EvidenceV1, KnowledgeV1, RunV1, VerdictV1 } from '../contracts/index.ts';
import { encodePng } from '../coverage/png.ts';
import { newLedger, recordOutcome } from '../heal/flaky.ts';
import { computeRisk } from '../pr/risk.ts';
import type { Issue } from '../mcp/jobs.ts';
import { compileSpec, specFileName } from '../runner/spec.ts';
import type { Recording } from '../runner/types.ts';
import type { Schedule } from './data.ts';
import { chainHash, type AuditEvent, type Principal } from './ee.ts';
import { seedSetup } from './pages/setup-config.ts';

const write = (path: string, value: unknown) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof value === 'string' || Buffer.isBuffer(value) ? value : `${JSON.stringify(value, null, 2)}\n`);
};

const TESTS: Record<string, string> = {
  'checkout-card': `---
id: checkout-card
flow: checkout
tags: smoke
---
# A shopper pays by card

## Steps

1. Open the home page
2. Add the blue mug to the cart
3. Go to checkout
4. Pay with the test card
5. Confirm the order

## Expectations

- The order confirmation shows an order number
`,
  'login-email': `---
id: login-email
flow: login
tags: smoke
---
# A user signs in with email

## Steps

1. Open the sign in page
2. Enter the demo user's email and password
3. Select Sign in

## Expectations

- The account page greets the user by name
`,
  'search-products': `---
id: search-products
flow: search
---
# A shopper searches for a product

## Steps

1. Open the home page
2. Search for "mug"

## Expectations

- At least one mug is listed
`,
  'contact-form': `---
id: contact-form
flow: contact
---
# A visitor sends a message

## Steps

1. Open the contact page
2. Enter "Ada" as the name
3. Send the message

## Expectations

- A thank you message greets Ada
`,
};

/** A grey wireframe of a page, so evidence has something to show without a browser. */
function wireframe(seed: number, failed: boolean): Buffer {
  const width = 640;
  const height = 400;
  const data = new Uint8Array(width * height * 4);
  const box = (x0: number, y0: number, w: number, h: number, v: number, r = v, g = v, b = v) => {
    for (let y = y0; y < Math.min(height, y0 + h); y++) {
      for (let x = x0; x < Math.min(width, x0 + w); x++) {
        const i = (y * width + x) * 4;
        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
        data[i + 3] = 255;
      }
    }
  };
  box(0, 0, width, height, 250);
  box(0, 0, width, 48, 32);
  box(24, 16, 96, 16, 200);
  box(40, 80, 280 + (seed % 3) * 40, 24, 60);
  box(40, 124, 420, 12, 190);
  box(40, 146, 360, 12, 190);
  box(40, 190, 260, 36, 225);
  box(40, 242, 260, 36, 225);
  box(40, 300, 120, 36, 32);
  if (failed) box(332, 190, 268, 88, 252, 252, 226, 226);
  if (failed) box(348, 206, 200, 14, 0, 193, 31, 50);
  return encodePng({ width, height, data });
}

// A short recording of the failing checkout case, so the video player has something to play.
// tsc emits only .js into dist/, so a built copy reads it from the source tree beside it.
const videoFile = (): string | undefined => {
  const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
  for (const p of [here('./demo-video.webm'), here('../../src/dashboard/demo-video.webm')]) if (existsSync(p)) return p;
  return undefined;
};

const iso = (base: number, plusMs: number) => new Date(base + plusMs).toISOString();

export function seedDemo(root: string): void {
  const qa = join(root, 'qa');
  for (const [id, text] of Object.entries(TESTS)) write(join(qa, `${id}.qa.md`), text);
  const state = join(root, '.kaas-qa');
  const day = Date.parse('2026-11-26T09:00:00.000Z');
  const target = 'https://preview.acme-shop.test';

  type Outcome = 'passed' | 'failed';
  const plan: { id: string; trigger: RunV1['trigger']; at: number; commit: string; outcomes: Record<string, Outcome | 'running'> }[] = [
    { id: 'run-0042', trigger: 'pr', at: day + 6 * 3600e3, commit: '9f3c2a1d4e', outcomes: { 'checkout-card': 'failed', 'login-email': 'passed', 'search-products': 'passed', 'contact-form': 'passed' } },
    { id: 'run-0041', trigger: 'schedule', at: day + 3 * 3600e3, commit: '7a1b0c9e2f', outcomes: { 'checkout-card': 'passed', 'login-email': 'passed', 'search-products': 'failed', 'contact-form': 'passed' } },
    { id: 'run-0040', trigger: 'manual', at: day, commit: '7a1b0c9e2f', outcomes: { 'checkout-card': 'passed', 'login-email': 'passed', 'search-products': 'passed', 'contact-form': 'passed' } },
    { id: 'run-0039', trigger: 'mcp', at: day - 20 * 3600e3, commit: '51de88a03b', outcomes: { 'checkout-card': 'passed', 'login-email': 'passed', 'search-products': 'passed' } },
    { id: 'run-0043', trigger: 'pr', at: day + 7 * 3600e3, commit: 'c40e7712aa', outcomes: { 'checkout-card': 'passed', 'login-email': 'running', 'search-products': 'running' } },
  ];

  const messages: Record<string, Record<string, string>> = {
    'run-0042': { 'checkout-card': 'Step 5, "Confirm the order": the payment request failed with status 502 and no confirmation appeared.' },
    'run-0041': { 'search-products': 'Step 2, "Search for mug": the results list was empty.' },
  };

  for (const p of plan) {
    const running = Object.values(p.outcomes).includes('running');
    let t = 0;
    const cases: RunV1['cases'] = Object.entries(p.outcomes).map(([test_id, status], n) => {
      const ms = 1800 + ((n * 977 + p.at / 1000) % 2400);
      t += ms;
      const c: RunV1['cases'][number] = { test_id, status: status === 'running' && n > 1 ? 'queued' : status, cache_hit: n % 2 === 0 };
      if (status !== 'running') {
        c.duration_ms = Math.round(ms);
        c.evidence_ref = `.kaas-qa/evidence/${p.id}/${test_id}.json`;
      }
      return c;
    });
    const run: RunV1 = {
      schema: 'run.v1',
      id: p.id,
      trigger: p.trigger,
      target_url: target,
      commit: p.commit,
      cache_mode: 'replay',
      started_at: iso(p.at, 0),
      cases,
    };
    if (!running) run.ended_at = iso(p.at, t + 900);
    write(join(state, 'runs', `${p.id}.json`), run);
    if (messages[p.id]) write(join(state, 'runs', `${p.id}.messages.json`), messages[p.id]);

    for (const c of cases) {
      if (!c.evidence_ref) continue;
      const failed = c.status === 'failed';
      const steps = (TESTS[c.test_id] ?? '')
        .split('\n')
        .filter((l) => /^\d+\. /.test(l))
        .map((l) => l.replace(/^\d+\. /, ''));
      const dir = join(state, 'evidence', p.id);
      let at = 0;
      const bundle: EvidenceV1 = {
        schema: 'evidence.v1',
        run_id: p.id,
        test_id: c.test_id,
        trace_path: `${c.test_id}.trace.zip`,
        steps: steps.map((text, index) => {
          const last = index === steps.length - 1;
          const shot = `${c.test_id}-step-${index + 1}.png`;
          write(join(dir, shot), wireframe(index, failed && last));
          const dur = 300 + index * 140;
          const start = iso(p.at, at);
          at += dur;
          return {
            index,
            text,
            screenshot_path: shot,
            started_at: start,
            duration_ms: dur,
            console: [
              { level: 'info' as const, text: `navigated to step ${index + 1}`, ts: start },
              ...(failed && last
                ? [
                    { level: 'warn' as const, text: 'Payment field took 2400ms to become ready', ts: start },
                    { level: 'error' as const, text: 'TypeError: card.validate is not a function', ts: start },
                  ]
                : []),
            ],
            network: [
              { method: 'GET', url: `${target}/${index === 0 ? '' : c.test_id.split('-')[0]}`, status: 200, duration_ms: 84 + index * 11, redacted: false },
              ...(failed && last
                ? [{ method: 'POST', url: `${target}/api/payments?session=redacted`, status: 502, duration_ms: 2410, redacted: true }]
                : [{ method: 'GET', url: `${target}/api/cart`, status: 200, duration_ms: 41, redacted: false }]),
            ],
          };
        }),
      };
      const video = videoFile();
      if (failed && c.test_id === 'checkout-card' && video) {
        bundle.video_path = `${c.test_id}.webm`;
        write(join(dir, bundle.video_path), readFileSync(video));
      }
      write(join(dir, `${c.test_id}.trace.zip`), Buffer.from('PK\u0005\u0006' + '\u0000'.repeat(18), 'binary'));
      write(join(dir, `${c.test_id}.json`), bundle);
    }
  }

  const issues: Issue[] = [
    { id: 'issue-1', title: 'checkout-card fails at payment', status: 'open', test_id: 'checkout-card', run_id: 'run-0042', summary: messages['run-0042']?.['checkout-card'] ?? '', comments: ['Started after commit 9f3c2a1. The card field change is the likely cause.'], created_at: iso(day, 6 * 3600e3 + 5000) },
    { id: 'issue-2', title: 'search-products returns nothing for mug', status: 'fixed', test_id: 'search-products', run_id: 'run-0041', summary: messages['run-0041']?.['search-products'] ?? '', comments: [], created_at: iso(day, 3 * 3600e3 + 4000) },
    { id: 'issue-3', title: 'Footer links overlap on small screens', status: 'wont-fix', summary: 'Recorded by hand: the footer wraps under the cookie banner at 320px.', comments: [], created_at: iso(day, -30 * 3600e3) },
  ];
  write(join(state, 'issues.json'), issues);

  const knowledge: KnowledgeV1 = {
    schema: 'knowledge.v1',
    app: 'acme-shop',
    generated_at: iso(day, 0),
    routes: [
      { id: 'home', path: '/', title: 'Home' },
      { id: 'checkout', path: '/checkout', title: 'Checkout' },
      { id: 'login', path: '/login', title: 'Sign in' },
      { id: 'search', path: '/search', title: 'Search' },
      { id: 'returns', path: '/account/returns', title: 'Returns', requires_login: true },
      { id: 'wishlist', path: '/wishlist', title: 'Wishlist', requires_login: true },
    ],
    features: [
      { id: 'checkout', name: 'Checkout', routes: ['checkout'] },
      { id: 'login', name: 'Sign in', routes: ['login'] },
      { id: 'search', name: 'Search', routes: ['search'] },
      { id: 'returns', name: 'Returns', routes: ['returns'] },
      { id: 'wishlist', name: 'Wishlist', routes: ['wishlist'] },
    ],
    logins: [{ id: 'shopper', persona: 'shopper', route: 'login', secret_ref: 'QA_SHOPPER_LOGIN' }],
    edges: [
      { from: 'home', to: 'search', action: 'Search for a product' },
      { from: 'home', to: 'login', action: 'Select Sign in' },
      { from: 'home', to: 'checkout', action: 'Select Checkout' },
      { from: 'search', to: 'checkout', action: 'Add to cart and check out' },
      { from: 'login', to: 'wishlist', action: 'Open Wishlist' },
      { from: 'login', to: 'returns', action: 'Open Returns' },
      { from: 'wishlist', to: 'checkout', action: 'Move to cart and check out' },
    ],
  };
  write(join(state, 'knowledge', 'acme-shop.json'), knowledge);

  // Risk comes from the changed files, the same call `kaas-qa verdict` makes, so the demo shows real qa:risk labels.
  const verdict = (n: number, v: VerdictV1['verdict'], flows: string[], message: string, run: string, files: string[]): VerdictV1 => ({
    schema: 'verdict.v1',
    run_id: run,
    pr: { repo: 'acme/shop', number: n, head_sha: `${n}a7c9e0b1f2d3`, base_sha: '0000000aaaaaaa' },
    verdict: v,
    risk: computeRisk(files, knowledge, flows.length),
    affected_flows: flows,
    reasons: [{ flow: flows[0] ?? 'none', message }],
    evidence_refs: [],
    for_agent: { summary: message, repro_steps: [], failing_tests: [] },
  });
  const verdicts = [
    verdict(318, 'fail', ['checkout'], 'checkout-card failed at step 5.', 'run-0042', ['src/checkout/pay.ts', 'src/checkout/cart.ts']),
    verdict(317, 'pass', ['search', 'login'], 'All 2 affected flows passed.', 'run-0041', ['src/search/results.tsx', 'src/ui/header.tsx']),
    verdict(316, 'unverified', ['returns'], 'No test covers the returns flow.', '', ['src/account/returns.tsx']),
    verdict(315, 'pass', ['checkout'], 'All 1 affected flow passed.', 'run-0040', ['src/ui/price.tsx']),
    verdict(314, 'skipped', [], 'The diff touched docs only.', '', ['README.md', 'docs/returns.md']),
  ];
  // The failing verdict carries what Q5 writes for a fix: repro steps, the failing step and evidence.
  const failing = verdicts[0]!;
  failing.reasons = [{ flow: 'checkout', test_id: 'checkout-card', message: 'Failed at step "Confirm the order". POST /api/payments returned 502' }];
  failing.evidence_refs = ['.kaas-qa/evidence/run-0042/checkout-card.json'];
  failing.for_agent = {
    summary: 'A shopper pays by card: failed at step "Confirm the order". POST /api/payments returned 502',
    repro_steps: ['Open the home page', 'Add the blue mug to the cart', 'Go to checkout', 'Pay with the test card', 'Confirm the order'],
    failing_tests: ['checkout-card'],
    repro_command: 'npx kaas-qa run --test checkout-card',
    suspected_files: ['src/checkout/pay.ts', 'src/checkout/cart.ts'],
    failing_step: 'Confirm the order',
    expected: 'The order confirmation shows an order number',
    actual: 'POST /api/payments returned 502',
    evidence_links: ['.kaas-qa/evidence/run-0042/checkout-card.json'],
  };
  for (const v of verdicts) write(join(state, 'verdicts', `pr-${v.pr.number}.json`), v);
  // An earlier head of 318 that passed, so its page shows more than one run, and 319 still checking.
  const earlier = verdict(318, 'pass', ['checkout'], 'All 1 affected flow passed.', 'run-0039', ['src/checkout/cart.ts']);
  earlier.pr.head_sha = '318e1f00c2b4';
  write(join(state, 'verdicts', 'pr-318-318e1f0.json'), earlier);
  write(join(state, 'verdicts', 'pr-319.json'), verdict(319, 'unverified', ['checkout', 'login', 'search'], 'The tests did not finish.', 'run-0043', ['src/ui/button.tsx', 'src/ui/form.tsx', 'src/ui/theme.ts', 'src/search/box.tsx', 'src/account/view.tsx', 'src/ui/layout.tsx', 'src/ui/nav.tsx', 'src/ui/icons.tsx']));

  const schedules: Schedule[] = [
    { id: 'nightly', name: 'Nightly smoke', kind: 'schedule', cron: '0 3 * * *', target_url: target, tests: ['checkout-card', 'login-email', 'search-products', 'contact-form'], enabled: true },
    { id: 'checkout-monitor', name: 'Checkout monitor', kind: 'monitor', cron: '*/15 * * * *', target_url: 'https://acme-shop.test', tests: ['checkout-card'], enabled: true },
    { id: 'weekly-full', name: 'Weekly full suite', kind: 'schedule', cron: '0 6 * * 1', target_url: 'https://staging.acme-shop.test', tests: ['checkout-card', 'login-email'], enabled: false },
  ];
  write(join(state, 'schedules.json'), schedules);

  let ledger = newLedger();
  for (let i = 0; i < 3; i++) ledger = recordOutcome(ledger, 'search-products', 'flip', iso(day, i * 3600e3));
  write(join(state, 'flaky.json'), ledger);

  const principals: Principal[] = [
    { id: 'u-ada', name: 'Ada Park', kind: 'user', org: 'acme', teams: ['web'], roles: [{ role: 'owner', scope: { kind: 'org', id: 'acme' } }] },
    { id: 'u-sam', name: 'Sam Ortiz', kind: 'user', org: 'acme', teams: ['web'], roles: [{ role: 'admin', scope: { kind: 'org', id: 'acme' } }] },
    { id: 'u-lee', name: 'Lee Chen', kind: 'user', org: 'acme', teams: ['payments'], roles: [{ role: 'member', scope: { kind: 'team', id: 'payments' } }] },
    { id: 'u-kim', name: 'Kim Novak', kind: 'user', org: 'acme', roles: [{ role: 'viewer', scope: { kind: 'org', id: 'acme' } }], disabled: true },
    { id: 'bot-qa-1', name: 'QA agent', kind: 'bot', org: 'acme', roles: [{ role: 'bot', scope: { kind: 'repo', id: 'acme/shop' } }] },
    { id: 'svc-ci', name: 'CI', kind: 'service', org: 'acme', roles: [{ role: 'member', scope: { kind: 'repo', id: 'acme/shop' } }] },
  ];
  write(join(state, 'ee', 'principals.json'), principals);

  const raw: Omit<AuditEvent, 'seq' | 'prev_hash' | 'hash'>[] = [
    { time: iso(day, -2 * 3600e3), actor: 'u-ada', action: 'admin.users', resource: 'acme', outcome: 'allow', reason: 'authz.granted', data: { user: 'u-lee', role: 'member' } },
    { time: iso(day, -3600e3), actor: 'u-sam', action: 'policy.edit', resource: 'acme', outcome: 'allow', reason: 'authz.granted', data: { layer: 'org' } },
    { time: iso(day, 0), actor: 'svc-ci', action: 'run.start', resource: 'acme/shop', outcome: 'allow', reason: 'authz.granted', data: { run: 'run-0040' } },
    { time: iso(day, 3 * 3600e3), actor: 'bot-qa-1', action: 'approve', resource: 'acme/shop', outcome: 'deny', reason: 'authz.human_required', data: {} },
    { time: iso(day, 6 * 3600e3), actor: 'svc-ci', action: 'run.start', resource: 'acme/shop', outcome: 'allow', reason: 'authz.granted', data: { run: 'run-0042' } },
    { time: iso(day, 6.5 * 3600e3), actor: 'u-kim', action: 'run.read', resource: 'acme/shop', outcome: 'deny', reason: 'authz.deprovisioned', data: {} },
    { time: iso(day, 7 * 3600e3), actor: 'u-lee', action: 'run.retry', resource: 'acme/shop', outcome: 'error', reason: 'authz.granted', data: { run: 'run-0042' } },
  ];
  let prev = '';
  const lines = raw.map((e, i) => {
    const event: AuditEvent = { ...e, seq: i + 1, prev_hash: prev || '0'.repeat(64), hash: '' };
    event.hash = chainHash(prev, event);
    prev = event.hash;
    return JSON.stringify(event);
  });
  write(join(state, 'ee', 'audit.jsonl'), `${lines.join('\n')}\n`);
  seedSetup(root);
  seedHistory(root);
  seedSpecs(root);
}

/** Recordings of passing runs, so case pages show a compiled spec: one written to qa/specs, one not yet. */
function seedSpecs(root: string): void {
  const role = (r: string, name: string) => ({ kind: 'role' as const, role: r, name });
  const checkout: Recording = {
    test_id: 'checkout-card',
    source: 'qa/checkout-card.qa.md',
    title: 'A shopper pays by card',
    steps: [
      { kind: 'step', text: 'Open the home page', actions: [{ action: 'goto', path: '/' }] },
      { kind: 'step', text: 'Add the blue mug to the cart', actions: [{ action: 'click', locator: role('button', 'Add Blue mug to cart') }] },
      { kind: 'step', text: 'Go to checkout', actions: [{ action: 'click', locator: role('link', 'Checkout') }, { action: 'expect_url', contains: '/checkout' }] },
      {
        kind: 'step',
        text: 'Pay with the test card',
        actions: [
          { action: 'fill', locator: { kind: 'label', text: 'Card number' }, value: '4242 4242 4242 4242' },
          { action: 'fill', locator: { kind: 'label', text: 'Expiry' }, value: '12/30' },
          { action: 'fill', locator: { kind: 'label', text: 'CVC' }, value: '123' },
        ],
      },
      { kind: 'step', text: 'Confirm the order', actions: [{ action: 'click', locator: role('button', 'Place order') }] },
      { kind: 'expectation', text: 'The order confirmation shows an order number', actions: [{ action: 'expect_text', locator: { kind: 'testid', id: 'order-number' }, text: 'Order #' }] },
    ],
  };
  const login: Recording = {
    test_id: 'login-email',
    source: 'qa/login-email.qa.md',
    title: 'A user signs in with email',
    steps: [
      { kind: 'step', text: 'Open the sign in page', actions: [{ action: 'goto', path: '/login' }] },
      {
        kind: 'step',
        text: "Enter the demo user's email and password",
        actions: [
          { action: 'fill', locator: { kind: 'label', text: 'Email' }, value: 'demo@acme-shop.test' },
          { action: 'fill', locator: { kind: 'label', text: 'Password' }, value: 'demo-pass-1' },
        ],
      },
      { kind: 'step', text: 'Select Sign in', actions: [{ action: 'click', locator: role('button', 'Sign in') }] },
      { kind: 'expectation', text: 'The account page greets the user by name', actions: [{ action: 'expect_visible', locator: role('heading', 'Hello, Demo') }] },
    ],
  };
  for (const r of [checkout, login]) write(join(root, '.kaas-qa', 'recordings', `${r.test_id}.json`), r);
  write(join(root, 'qa', 'specs', specFileName(login.test_id)), compileSpec(login));
}

/** A small git history, so coverage risk has recent changes to weigh. Skipped when git is missing. */
function seedHistory(root: string): void {
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Demo', '-c', 'user.email=demo@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, stdio: 'ignore' });
  const changes = ['src/checkout/pay.ts', 'src/returns/form.ts', 'src/returns/label.ts', 'src/checkout/cart.ts', 'src/wishlist/list.ts', 'src/returns/policy.ts', 'src/search/index.ts'];
  try {
    git('init', '-q');
    changes.forEach((file, i) => {
      write(join(root, file), `// change ${i + 1}\n`);
      git('add', '-A');
      git('commit', '-q', '-m', `Change ${file}`);
    });
  } catch {
    // No git: the coverage page shows zero recent commits.
  }
}
