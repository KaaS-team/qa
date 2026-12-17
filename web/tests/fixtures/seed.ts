/**
 * The seeded workspace the web screenshots run against (ticket F03). It starts from the dashboard demo (tests, web
 * runs, evidence, issues, verdicts with all four outcomes, a knowledge graph, schedules) and adds what the web app's
 * newer pages read: a second application, runs of every mode with passes and failures, findings for mobile, api,
 * load, visual, a11y, security and llm-eval, the issue board, k6 summaries, visual baselines, mobile builds and a
 * connected repo. Every record validates against its contract, so a page draws the same data the real API serves.
 *
 * PAGES lists, per web page, the query its seeded shot opens with and the /api/v1 paths it calls.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { validate, type EvidenceV1, type FindingV1, type KnowledgeV1, type RunV1 } from '../../../src/contracts/index.ts';
import { encodePng } from '../../../src/coverage/png.ts';
import { visualFingerprint } from '../../../src/coverage/triage.ts';
import { seedDemo } from '../../../src/dashboard/demo.ts';
import { writeFindings } from '../../../src/modes/findings.ts';
import { ingestRun, saveStore, setStatus, type IssueStore } from '../../../src/tracker/lifecycle.ts';

/** A run every detail page opens in its seeded shot. */
export const WEB_RUN = 'run-0042';
export const WEB_CASE = 'checkout-card';
export const MOBILE_RUN = 'run-0044';
export const VISUAL_STEP = 'checkout-pay';

export interface PageSeed {
  /** Appended to the route for both shots, so a detail page opens a real run. */
  query: string;
  /** The /api/v1 paths the page calls, without the prefix. Each answers 200 with data in the seeded workspace. */
  api: string[];
}

/** Every page in web/src/pages, by route. test/web-screens.test.ts fails when a page is missing here. */
export const PAGES: Record<string, PageSeed> = {
  '/': { query: '', api: ['insights/home'] },
  '/apps/': { query: '', api: ['apps'] },
  '/insights/': { query: '', api: ['insights'] },
  '/issues/': { query: '', api: ['issues-board'] },
  '/load/': { query: '', api: ['load'] },
  '/map/': { query: '', api: ['map'] },
  '/mobile/': { query: '', api: ['mobile'] },
  '/mobile/run/': { query: `?id=${MOBILE_RUN}`, api: [`mobile/runs/${MOBILE_RUN}`] },
  '/onboarding/': { query: '', api: ['apps'] },
  '/prs/': { query: '', api: ['prs'] },
  '/runs/': { query: '', api: ['runs'] },
  '/runs/run/': { query: `?id=${WEB_RUN}&case=${WEB_CASE}`, api: [`runs/${WEB_RUN}/view`, `runs/${WEB_RUN}/cases/${WEB_CASE}`] },
  '/security/': { query: '', api: ['security'] },
  '/settings/': { query: '', api: ['settings/project'] },
  '/tests/': { query: '', api: ['tests/draft', 'tests/suggestions'] },
  '/visual/': { query: `#step=${VISUAL_STEP}`, api: ['visual', `visual/${VISUAL_STEP}`] },
};

const write = (path: string, value: unknown) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof value === 'string' || Buffer.isBuffer(value) ? value : `${JSON.stringify(value, null, 2)}\n`);
};

function checked<T>(schema: Parameters<typeof validate>[0], value: T): T {
  const errors = validate(schema, value);
  if (errors.length) throw new Error(`seed: ${schema}: ${errors.join('; ')}`);
  return value;
}

const DAY = Date.parse('2026-11-26T09:00:00.000Z');
const iso = (hours: number, ms = 0) => new Date(DAY + hours * 3600e3 + ms).toISOString();

/** A flat picture: background, a header bar and some blocks, with an optional red block where something changed. */
function picture(width: number, height: number, blocks: [number, number, number, number, number][], mark?: [number, number, number, number]): Buffer {
  const data = new Uint8Array(width * height * 4);
  const fill = (x0: number, y0: number, w: number, h: number, r: number, g: number, b: number) => {
    for (let y = Math.max(0, y0); y < Math.min(height, y0 + h); y++) {
      for (let x = Math.max(0, x0); x < Math.min(width, x0 + w); x++) {
        const i = (y * width + x) * 4;
        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
        data[i + 3] = 255;
      }
    }
  };
  fill(0, 0, width, height, 248, 248, 246);
  fill(0, 0, width, Math.round(height / 12), 28, 28, 30);
  for (const [x, y, w, h, v] of blocks) fill(x, y, w, h, v, v, v);
  if (mark) fill(mark[0], mark[1], mark[2], mark[3], 224, 49, 49);
  return encodePng({ width, height, data });
}

const phone = (n: number, broken = false) =>
  picture(
    270,
    560,
    [
      [20, 70, 150 + (n % 3) * 30, 18, 60],
      [20, 104, 230, 10, 190],
      [20, 122, 200, 10, 190],
      [20, 160, 230, 120, 226],
      [20, 480, 230, 40, 32],
    ],
    broken ? [20, 300, 230, 60] : undefined,
  );

type Outcome = RunV1['cases'][number]['status'];

/** A finished run of one mode: each case gets a duration that adds up across the run. */
function run(id: string, mode: NonNullable<RunV1['mode']>, hours: number, target: string, cases: Record<string, Outcome>, trigger: RunV1['trigger'] = 'schedule'): RunV1 {
  let t = 0;
  const list = Object.entries(cases).map(([test_id, status], n) => {
    const duration_ms = 1200 + n * 830;
    t += duration_ms;
    return { test_id, status, duration_ms, cache_hit: n % 2 === 1 };
  });
  return checked('run.v1', {
    schema: 'run.v1',
    id,
    trigger,
    target_url: target,
    commit: '9f3c2a1d4e',
    cache_mode: 'replay',
    started_at: iso(hours),
    ended_at: iso(hours, t + 600),
    mode,
    cases: list,
  } satisfies RunV1);
}

let n = 0;
function finding(run_id: string, mode: FindingV1['mode'], kind: string, severity: FindingV1['severity'], title: string, extra: Partial<FindingV1> = {}): FindingV1 {
  n += 1;
  return {
    schema: 'finding.v1',
    id: `f-${String(n).padStart(3, '0')}`,
    run_id,
    mode,
    kind,
    severity,
    title,
    fingerprint: extra.fingerprint ?? `${mode}:${kind}:${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60)}`,
    evidence_refs: [`.kaas-qa/runs/${run_id}.json`],
    ...extra,
  };
}

/** Fills `root` with the seeded workspace. `root` should be an empty folder. */
export function seedWorkspace(root: string): void {
  n = 0;
  seedDemo(root);
  const state = join(root, '.kaas-qa');
  const shop = 'https://preview.acme-shop.test';
  const support = 'https://support.acme-shop.test';

  // A second application: the support site with its own chat assistant, mapped in its own knowledge graph.
  // The map and the apps page read the first app (acme-shop); runs, findings and insights span both.
  const helpdesk: KnowledgeV1 = {
    schema: 'knowledge.v1',
    app: 'acme-support',
    generated_at: iso(0),
    routes: [
      { id: 'help', path: '/', title: 'Help centre' },
      { id: 'article', path: '/articles/:id', title: 'Article' },
      { id: 'chat', path: '/chat', title: 'Ask the assistant' },
      { id: 'tickets', path: '/tickets', title: 'My tickets', requires_login: true },
    ],
    features: [
      { id: 'articles', name: 'Help articles', routes: ['help', 'article'] },
      { id: 'assistant', name: 'Support assistant', routes: ['chat'] },
      { id: 'tickets', name: 'Support tickets', routes: ['tickets'] },
    ],
    logins: [{ id: 'customer', persona: 'customer', route: 'tickets', secret_ref: 'QA_SUPPORT_LOGIN' }],
    edges: [
      { from: 'help', to: 'article', action: 'Open an article' },
      { from: 'help', to: 'chat', action: 'Select Ask the assistant' },
    ],
  };
  write(join(state, 'knowledge', 'acme-support.json'), checked('knowledge.v1', helpdesk));

  // Runs of every mode besides web, with passes and failures.
  const runs: RunV1[] = [
    run(MOBILE_RUN, 'mobile', 4, 'https://mobile.invalid/pixel-8', { 'mobile-checkout': 'failed', 'mobile-login': 'passed', 'mobile-search': 'passed' }, 'pr'),
    run('run-0045', 'mobile', 2, 'https://mobile.invalid/iphone-15', { 'mobile-checkout': 'passed', 'mobile-login': 'passed' }),
    run('run-0046', 'api', 5, 'https://api.acme-shop.test', { 'orders-create': 'failed', 'products-list': 'failed', 'cart-read': 'passed', 'auth-token': 'passed' }, 'pr'),
    run('run-0047', 'load', 1, shop, { 'checkout-load': 'failed' }),
    run('run-0048', 'load', -18, shop, { 'checkout-load': 'passed' }),
    run('run-0049', 'visual', 5.5, shop, { 'visual-checkout': 'failed', 'visual-home': 'failed', 'visual-login': 'passed' }, 'pr'),
    run('run-0050', 'a11y', 3.5, shop, { 'a11y-checkout': 'failed', 'a11y-home': 'passed' }),
    run('run-0051', 'security', 2.5, shop, { 'zap-baseline': 'failed' }),
    run('run-0052', 'llm-eval', 1.5, support, { 'assistant-refunds': 'failed', 'assistant-tone': 'passed', 'assistant-handoff': 'passed' }),
    run('run-0053', 'voice', -4, support, { 'voice-order-status': 'passed', 'voice-handoff': 'passed' }),
  ];
  for (const r of runs) write(join(state, 'runs', `${r.id}.json`), r);
  write(join(state, 'runs', `${MOBILE_RUN}.messages.json`), { 'mobile-checkout': 'Step 4, "Pay with the saved card": the app closed on the payment screen.' });
  write(join(state, 'runs', 'run-0046.messages.json'), {
    'orders-create': 'POST /orders answered 500 for a cart with one item.',
    'products-list': 'GET /products returned a price as a string, the schema says number.',
  });

  // Evidence with phone screenshots for the mobile runs, so the watch page shows steps.
  const steps = ['Open the app', 'Sign in as the shopper', 'Add the blue mug to the cart', 'Pay with the saved card'];
  for (const r of runs.filter((x) => x.mode === 'mobile')) {
    for (const c of r.cases) {
      const dir = join(state, 'evidence', r.id);
      const failed = c.status === 'failed';
      const bundle: EvidenceV1 = {
        schema: 'evidence.v1',
        run_id: r.id,
        test_id: c.test_id,
        steps: steps.map((text, index) => {
          const shot = `${c.test_id}-step-${index + 1}.png`;
          write(join(dir, shot), phone(index, failed && index === steps.length - 1));
          return { index, text, screenshot_path: shot, started_at: iso(4, index * 900), duration_ms: 700 + index * 150, console: [], network: [] };
        }),
      };
      write(join(dir, `${c.test_id}.json`), checked('evidence.v1', bundle));
      c.evidence_ref = `.kaas-qa/evidence/${r.id}/${c.test_id}.json`;
    }
    write(join(state, 'runs', `${r.id}.json`), checked('run.v1', r));
  }

  // Mobile builds and the devices that can run them.
  const builds = join(state, 'mobile', 'builds');
  write(join(builds, 'acme-shop-2.4.0.apk'), Buffer.alloc(18 * 1024 * 1024 + 4096, 1));
  write(join(builds, 'acme-shop-2.4.0.ipa'), Buffer.alloc(24 * 1024 * 1024 + 8192, 1));
  utimesSync(join(builds, 'acme-shop-2.4.0.apk'), new Date(iso(3)), new Date(iso(3)));
  utimesSync(join(builds, 'acme-shop-2.4.0.ipa'), new Date(iso(2)), new Date(iso(2)));
  write(join(state, 'mobile', 'devices.json'), {
    devices: [
      { id: 'pixel-8', name: 'Pixel 8 (API 34)', platform: 'android', kind: 'emulator' },
      { id: 'iphone-15', name: 'iPhone 15 (iOS 17)', platform: 'ios', kind: 'simulator' },
      { id: 'galaxy-s23', name: 'Galaxy S23', platform: 'android', kind: 'device' },
    ],
  });

  // k6 summaries: one run over its p95 limit, one inside every limit.
  const summary = (p95: number, ok: boolean, rate: number) => ({
    metrics: {
      http_req_duration: { values: { min: 41, med: Math.round(p95 * 0.45), avg: Math.round(p95 * 0.52), 'p(90)': Math.round(p95 * 0.86), 'p(95)': p95, max: Math.round(p95 * 2.1) }, thresholds: { 'p(95)<500': { ok } } },
      http_reqs: { values: { count: 12480, rate: 41.6 } },
      http_req_failed: { values: { rate }, thresholds: { 'rate<0.01': { ok: true } } },
    },
  });
  for (const [id, body, hours] of [
    ['run-0047', summary(712, false, 0.004), 1],
    ['run-0048', summary(388, true, 0.001), -18],
  ] as const) {
    const file = join(state, 'load', id, 'summary.json');
    write(file, body);
    utimesSync(file, new Date(iso(hours)), new Date(iso(hours)));
  }

  // Visual review: changed steps with each triage label, one new step and one matching its baseline.
  const vis = join(state, 'visual');
  const page = (shift: number, mark?: [number, number, number, number]) =>
    picture(480, 300, [
      [24, 48, 200 + shift, 20, 60],
      [24, 84, 320, 10, 190],
      [24, 102, 280, 10, 190],
      [24, 140, 200, 90, 226],
      [256, 140, 200, 90, 226],
      [24, 250 + Math.round(shift / 4), 110, 28, 32],
    ], mark);
  const visual: { step: string; baseline: boolean; changed: boolean; detail?: string; title: string; status?: FindingV1['status'] }[] = [
    { step: VISUAL_STEP, baseline: true, changed: true, title: 'The Pay button moved below the card form', detail: 'bug: The Pay button dropped 40px and now overlaps the terms text.' },
    { step: 'home-hero', baseline: true, changed: true, title: 'The home hero has a new headline', detail: 'intended: The headline copy changed in the same pull request.' },
    { step: 'product-card', baseline: true, changed: true, title: 'Product card shadow changed' },
    { step: 'search-results', baseline: false, changed: false, title: '' },
    { step: 'login-form', baseline: true, changed: false, title: 'Login form spacing changed', status: 'resolved' },
  ];
  const findings: FindingV1[] = [];
  for (const v of visual) {
    const file = `${v.step}.png`;
    write(join(vis, 'actual', file), page(v.changed ? 40 : 0, v.changed ? [24, 250, 110, 28] : undefined));
    if (v.baseline) write(join(vis, 'baseline', file), page(0));
    if (v.changed) write(join(vis, 'diff', file), picture(480, 300, [], [24, 250, 110, 38]));
    if (v.title) {
      findings.push(
        finding('run-0049', 'visual', 'visual-change', v.changed ? 'major' : 'minor', v.title, {
          fingerprint: visualFingerprint(v.step),
          location: { url: `${shop}/${v.step.split('-')[0]}`, step: 2 },
          evidence_refs: [`.kaas-qa/visual/diff/${file}`],
          ...(v.detail ? { detail: v.detail } : {}),
          ...(v.status ? { status: v.status } : {}),
        }),
      );
    }
  }

  findings.push(
    finding('run-0042', 'web', 'flow-failed', 'major', 'Checkout fails when paying by card', { location: { url: `${shop}/checkout`, test_id: 'checkout-card', step: 4 } }),
    finding(MOBILE_RUN, 'mobile', 'crash', 'critical', 'The app closes on the payment screen', { location: { screen: 'PaymentActivity', test_id: 'mobile-checkout', step: 3 }, detail: 'Android 14 on Pixel 8. The crash repeats on every attempt.' }),
    finding(MOBILE_RUN, 'mobile', 'layout', 'minor', 'The cart total is cut off on small screens', { location: { screen: 'CartActivity' } }),
    finding('run-0046', 'api', 'server-error', 'critical', 'Creating an order answers 500', { location: { endpoint: 'POST /orders' }, detail: 'A cart with one item is enough to trigger it.' }),
    finding('run-0046', 'api', 'schema-mismatch', 'major', 'Product prices come back as text, not numbers', { location: { endpoint: 'GET /products' } }),
    finding('run-0047', 'load', 'threshold', 'major', 'Checkout is slower than its limit under load', { detail: 'p95 was 712ms against a limit of 500ms at 40 requests a second.', location: { endpoint: 'POST /checkout' } }),
    finding('run-0050', 'a11y', 'wcag', 'critical', 'The card number field has no label', { location: { url: `${shop}/checkout` }, detail: 'WCAG 2.2 1.3.1 and 4.1.2: screen readers announce it as an unlabelled edit field.' }),
    finding('run-0050', 'a11y', 'wcag', 'major', 'Muted text on the checkout page is below 4.5:1 contrast', { location: { url: `${shop}/checkout` } }),
    finding('run-0050', 'a11y', 'wcag', 'minor', 'Focus is not visible on the cookie banner buttons', { location: { url: `${shop}/` }, status: 'resolved' }),
    finding('run-0051', 'security', 'zap-alert', 'major', 'No Content-Security-Policy header on checkout', { location: { url: `${shop}/checkout` } }),
    finding('run-0051', 'security', 'zap-alert', 'minor', 'The session cookie is sent without the Secure flag', { location: { url: `${shop}/login` } }),
    finding('run-0051', 'security', 'zap-alert', 'info', 'The server header names its version', { location: { url: `${shop}/` }, status: 'ignored' }),
    finding('run-0052', 'llm-eval', 'factuality', 'major', 'The assistant promises refunds after 60 days; the policy says 30', { location: { url: `${support}/chat`, test_id: 'assistant-refunds' }, trace_id: 'trace-7f3a' }),
    finding('run-0052', 'llm-eval', 'tone', 'minor', 'The assistant answers a complaint with a joke', { location: { url: `${support}/chat`, test_id: 'assistant-tone' }, status: 'resolved' }),
  );
  // An earlier api run saw the same 500, so the issue board folds two findings into one issue.
  findings.push(finding('run-0041', 'api', 'server-error', 'critical', 'Creating an order answers 500', { location: { endpoint: 'POST /orders' } }));
  writeFindings(root, findings);

  // The issue board: one issue per fingerprint, then the states a team leaves behind.
  let store: IssueStore = { issues: [], runs: [] };
  const byRun = new Map<string, FindingV1[]>();
  for (const f of findings) byRun.set(f.run_id, [...(byRun.get(f.run_id) ?? []), f]);
  for (const id of [...byRun.keys()].sort()) store = ingestRun(store, id, byRun.get(id) ?? [], 100);
  // Every run here is recent, so no open issue has gone unseen yet.
  for (const i of store.issues) if (i.status === 'open') i.missed_runs = 0;
  const fp = (title: string) => findings.find((f) => f.title === title)?.fingerprint ?? '';
  setStatus(store, fp('The cart total is cut off on small screens'), 'resolved');
  setStatus(store, fp('Product card shadow changed'), 'ignored');
  const crash = store.issues.find((i) => i.fingerprint === fp('The app closes on the payment screen'));
  if (crash) crash.external = { tracker: 'jira', id: 'SHOP-412', url: 'https://acme.atlassian.net/browse/SHOP-412' };
  const prices = store.issues.find((i) => i.fingerprint === fp('Product prices come back as text, not numbers'));
  if (prices) Object.assign(prices, { status: 'resolved', resolved_by: 'tracker', external: { tracker: 'linear', id: 'API-88', url: 'https://linear.app/acme/issue/API-88' } });
  saveStore(root, store);

  // A connected repo whose CI runs kaas-qa, so onboarding shows every step done.
  write(join(root, '.github', 'workflows', 'qa.yml'), 'name: qa\non: pull_request\njobs:\n  verdict:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npx kaas-qa verdict\n');
  try {
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/shop.git'], { cwd: root, stdio: 'ignore' });
  } catch {
    // No git: the repo step shows as not connected.
  }
}
