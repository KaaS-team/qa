// Case pages: the list with search and filters, the case page with steps, spec, history strip, flaky flag
// and Run now, the New test page with preview and save, and the POST routes' origin, size and type checks.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createStore, route, seedDemo, startDashboard, type Store } from '../src/dashboard/index.ts';
import { applyFilters, caseViews, checkDraft, composeMarkdown, emptyDraft, lines, readDraft, readFilters, slug, type Draft } from '../src/dashboard/pages/case-data.ts';
import { CASE_SCREENS } from '../src/dashboard/pages/case-screens.ts';
import { CASES_CSS } from '../src/dashboard/pages/case-ui.ts';
import { CASE_CSP, isCasesPost } from '../src/dashboard/routes-cases.ts';
import { ToolInputError } from '../src/mcp/types.ts';
import { parseQaMarkdown } from '../src/runner/markdown.ts';

const tmp = (p: string) => mkdtempSync(join(tmpdir(), `kaas-cases-${p}-`));
const demoRoot = tmp('demo');
seedDemo(demoRoot);
const demo = createStore(demoRoot);
const get = (store: Store, url: string) => {
  const r = route(store, 'GET', url);
  return { status: r.status, body: String(r.body), headers: r.headers ?? {} };
};

const PAGES = ['/cases', '/cases?q=mug', '/cases?status=failed', '/cases?feature=checkout', '/cases?flaky=1', '/cases/checkout-card', '/cases/search-products', '/cases/login-email', '/cases/new'];

test('every case page renders with one h1, the case stylesheet, form-action self and no script or inline style', () => {
  for (const url of PAGES) {
    const r = get(demo, url);
    assert.equal(r.status, 200, url);
    assert.equal(r.body.match(/<h1>/g)?.length, 1, `${url}: one h1`);
    assert.match(r.body, /<link rel="stylesheet" href="\/_ui\/cases.css">/, url);
    assert.doesNotMatch(r.body, /<script|style="/i, `${url}: no script, no inline style`);
    assert.doesNotMatch(r.body, /—/, `${url}: no em dash`);
    assert.equal(r.headers['content-security-policy'], CASE_CSP);
  }
  assert.match(CASE_CSP, /form-action 'self'/);
  const css = route(demo, 'GET', '/_ui/cases.css');
  assert.equal(css.status, 200);
  assert.match(css.type, /text\/css/);
});

test('the case list searches and filters by status, feature and flaky', () => {
  const all = get(demo, '/cases').body;
  for (const id of ['checkout-card', 'login-email', 'search-products', 'contact-form']) assert.match(all, new RegExp(`/cases/${id}"`));
  assert.match(all, /4 cases · /);
  assert.match(all, /role="search"/);
  assert.match(all, /<option value="checkout">Checkout<\/option>/, 'features read their names from the knowledge graph');
  assert.match(all, /href="\/cases\/new"[^>]*>New test</);

  const searched = get(demo, '/cases?q=mug').body;
  assert.match(searched, /Showing 2 of 4 cases/, 'search reaches step text');
  assert.match(searched, /value="mug"/, 'the search box keeps the query');
  assert.match(searched, /href="\/cases"[^>]*>Clear</);

  const views = caseViews(demo);
  assert.deepEqual(applyFilters(views, readFilters(new URLSearchParams('feature=checkout'))).map((c) => c.id), ['checkout-card']);
  assert.deepEqual(applyFilters(views, readFilters(new URLSearchParams('flaky=1'))).map((c) => c.id), ['checkout-card', 'search-products']);
  assert.deepEqual(applyFilters(views, readFilters(new URLSearchParams('status=passed&q=shopper'))).map((c) => c.id), ['checkout-card', 'search-products']);
  assert.equal(readFilters(new URLSearchParams('status=bogus')).status, '', 'an unknown status is ignored');

  const none = get(demo, '/cases?q=wishlist').body;
  assert.match(none, /No cases match/);
  assert.match(none, /Clear filters/);
});

test('an empty workspace shows a first-test empty state on the list and a blank New test page', () => {
  const store = createStore(tmp('empty'));
  const list = get(store, '/cases').body;
  assert.match(list, /No cases yet/);
  assert.match(list, /href="\/cases\/new"/);
  assert.doesNotMatch(list, /role="search"/, 'no filter bar with nothing to filter');
  assert.match(get(store, '/cases/new').body, /Nothing to preview yet/);
  assert.equal(get(store, '/cases/checkout-card').status, 404);
});

test('the case page shows steps, the compiled spec, a pass-rate strip, the flaky flag and Run now', () => {
  const card = get(demo, '/cases/checkout-card').body;
  assert.match(card, /<li>Add the blue mug to the cart<\/li>/);
  assert.match(card, /qa\/specs\/checkout-card.spec.ts/);
  assert.match(card, /From the last passing run, not written yet/);
  assert.match(card, /getByRole\(&quot;button&quot;, \{ name: &quot;Place order&quot;/);
  assert.match(card, /role="img" aria-label="Last 5 results: 4 passed, 1 failed"/);
  assert.match(card, /This test looks flaky/);
  assert.match(card, /action="\/cases\/checkout-card\/run"/);
  assert.match(card, /value="https:\/\/preview.acme-shop.test"/, 'Run now offers the last target URL');
  assert.match(card, />Run now</);
  assert.match(card, /payment request failed with status 502/, 'history shows what broke');

  const login = get(demo, '/cases/login-email').body;
  assert.match(login, /In the repo/, 'a spec in qa/specs is shown as written');
  assert.match(login, /Running now/);
  assert.match(login, /type="submit" data-variant="primary" disabled>Running</, 'Run now waits while a run is going');

  const search = get(demo, '/cases/search-products').body;
  assert.match(search, /Quarantined as flaky/);
  assert.match(search, /Not compiled yet/);

  assert.match(get(demo, '/cases/contact-form?saved=1').body, /Test saved/);
  assert.equal(get(demo, '/cases/no-such-case').status, 404);
  assert.equal(get(demo, '/cases/checkout-card/extra').status, 404);
});

test('a draft composes into a markdown test the compiler parses back', () => {
  const d: Draft = {
    ...emptyDraft(),
    title: 'A shopper returns an order',
    goal: 'Make sure returns work.\nEnd to end.',
    feature: 'Returns',
    tags: 'Returns, smoke',
    preconditions: '- The shopper has a delivered order',
    steps: '1. Sign in\n\nOpen Orders\n* Select Return (data: orders)',
    expectations: 'A return label is ready',
  };
  const md = composeMarkdown(d);
  assert.match(md, /^---\nid: a-shopper-returns-an-order\nflow: returns\ntags: returns, smoke\n---\n# A shopper returns an order\n\nMake sure returns work. End to end.\n/);
  const t = parseQaMarkdown(md, 'qa/a-shopper-returns-an-order.qa.md');
  assert.equal(t.id, 'a-shopper-returns-an-order');
  assert.equal(t.flow, 'returns');
  assert.deepEqual(t.preconditions, ['The shopper has a delivered order']);
  assert.deepEqual(t.steps, [{ text: 'Sign in' }, { text: 'Open Orders' }, { text: 'Select Return', data_ref: 'orders' }]);
  assert.deepEqual(t.expectations, ['A return label is ready']);
  assert.deepEqual(t.tags, ['returns', 'smoke']);
  assert.equal(slug('  Café: pay & go!  '), 'cafe-pay-go');
  assert.deepEqual(lines(' - a \n\n2) b'), ['a', 'b']);
  const form = readDraft(new URLSearchParams({ title: 'x'.repeat(500), steps: 'a\r\nb' }));
  assert.equal(form.title.length, 200, 'fields are capped');
  assert.equal(form.steps, 'a\nb');
});

test('a draft is checked for a title, steps, expectations and a free, valid id', () => {
  const root = tmp('check');
  const ok = { ...emptyDraft(), title: 'Sign up', steps: 'Open sign up', expectations: 'Welcome shows' };
  assert.deepEqual(checkDraft(ok, root, new Set()), {});
  const e = checkDraft(emptyDraft(), root, new Set());
  assert.ok(e.title && e.steps && e.expectations);
  assert.equal(e.id, undefined, 'no id error on top of a missing title');
  assert.match(checkDraft(ok, root, new Set(['sign-up'])).id ?? '', /already exists/);
  assert.match(checkDraft({ ...ok, id: 'Bad Id' }, root, new Set()).id ?? '', /lowercase/);
  assert.match(checkDraft({ ...ok, id: 'new' }, root, new Set()).id ?? '', /New test page/);
  assert.match(checkDraft({ ...ok, title: '!!!' }, root, new Set()).id ?? '', /letters or numbers/);
});

test('isCasesPost matches only the two write routes', () => {
  assert.equal(isCasesPost(['cases', 'new']), true);
  assert.equal(isCasesPost(['cases', 'checkout-card', 'run']), true);
  assert.equal(isCasesPost(['cases']), false);
  assert.equal(isCasesPost(['cases', 'new', 'run']), false);
  assert.equal(isCasesPost(['issues', 'x', 'run']), false);
  assert.equal(route(demo, 'POST', '/cases/new').status, 405, 'route() itself stays GET only');
});

async function serve(root: string, startRun = async (_r: string, _u: string, _t: string) => ({ id: 'run-new' })) {
  const calls: string[][] = [];
  const logs: string[] = [];
  const server = await startDashboard({
    root,
    port: 0,
    log: (l) => logs.push(l),
    caseDeps: {
      startRun: async (r, u, t) => {
        calls.push([r, u, t]);
        return startRun(r, u, t);
      },
    },
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (path: string, form: Record<string, string>, headers: Record<string, string> = {}) =>
    fetch(base + path, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin', ...headers }, body: new URLSearchParams(form).toString() });
  return { server, base, post, calls, logs };
}

test('New test previews the markdown, saves it to qa/ and redirects to the new case', async () => {
  const root = tmp('save');
  seedDemo(root);
  const { server, base, post } = await serve(root);
  try {
    const draft = { title: 'A shopper <b>returns</b> an order', feature: 'returns', steps: 'Sign in\nOpen Orders', expectations: 'A label is ready' };
    const preview = await post('/cases/new', { ...draft, intent: 'preview' });
    assert.equal(preview.status, 200);
    assert.match(preview.headers.get('content-security-policy') ?? '', /form-action 'self'/);
    const body = await preview.text();
    assert.match(body, /qa\/a-shopper-b-returns-b-an-order.qa.md/);
    assert.match(body, /# A shopper &lt;b&gt;returns&lt;\/b&gt; an order/, 'the preview is escaped');
    assert.match(body, /1\. Sign in\n2\. Open Orders/);
    assert.equal(existsSync(join(root, 'qa', 'a-shopper-b-returns-b-an-order.qa.md')), false, 'preview writes nothing');

    const saved = await post('/cases/new', { ...draft, id: 'returns-order', intent: 'save' });
    assert.equal(saved.status, 303);
    assert.equal(saved.headers.get('location'), '/cases/returns-order?saved=1');
    const file = readFileSync(join(root, 'qa', 'returns-order.qa.md'), 'utf8');
    assert.equal(parseQaMarkdown(file, 'qa/returns-order.qa.md').steps.length, 2);
    const page = await (await fetch(`${base}/cases/returns-order?saved=1`)).text();
    assert.match(page, /Test saved/);
    assert.match(page, /Saved to qa\/returns-order.qa.md/);

    const again = await post('/cases/new', { ...draft, id: 'returns-order', intent: 'save' });
    assert.equal(again.status, 400);
    const againBody = await again.text();
    assert.match(againBody, /A test called returns-order already exists/);
    assert.match(againBody, /aria-invalid="true"/);
    assert.match(againBody, /href="#new-id"/, 'the error summary links to the field');
    assert.equal(readFileSync(join(root, 'qa', 'returns-order.qa.md'), 'utf8'), file, 'the existing file is untouched');

    const missing = await post('/cases/new', { title: '', intent: 'save' });
    assert.equal(missing.status, 400);
    assert.match(await missing.text(), /Fix 3 things before saving/);
  } finally {
    server.close();
  }
});

test('POST refuses other sites, other content types and large bodies', async () => {
  const root = tmp('guard');
  seedDemo(root);
  const { server, base, post } = await serve(root);
  try {
    const form = { title: 'X', steps: 'a', expectations: 'b', intent: 'save' };
    assert.equal((await post('/cases/new', form, { 'sec-fetch-site': 'cross-site' })).status, 403);
    const evil = await fetch(`${base}/cases/new`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://evil.example' }, body: new URLSearchParams(form).toString() });
    assert.equal(evil.status, 403);
    const nul = await fetch(`${base}/cases/new`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'null' }, body: new URLSearchParams(form).toString() });
    assert.equal(nul.status, 403, 'an opaque origin without Sec-Fetch-Site is refused');
    assert.equal((await post('/cases/new', form, { 'content-type': 'application/json' })).status, 415);
    assert.equal((await post('/cases/new', { ...form, goal: 'x'.repeat(70 * 1024) })).status, 413);
    assert.equal(existsSync(join(root, 'qa', 'x.qa.md')), false);
    assert.equal((await post('/cases/new/other', form)).status, 405, 'other POST paths stay read only');
    assert.equal((await post('/issues', form)).status, 405);
  } finally {
    server.close();
  }
});

test('Run now starts a run of one case and redirects to it, and explains a failure', async () => {
  const root = tmp('run');
  seedDemo(root);
  let fail: Error | undefined;
  const { server, post, calls, logs } = await serve(root, async () => {
    if (fail) throw fail;
    return { id: 'run-9000' };
  });
  try {
    const ok = await post('/cases/contact-form/run', { url: 'https://preview.acme-shop.test' });
    assert.equal(ok.status, 303);
    assert.equal(ok.headers.get('location'), '/runs/run-9000');
    assert.deepEqual(calls, [[root, 'https://preview.acme-shop.test', 'contact-form']]);

    const bad = await post('/cases/contact-form/run', { url: 'preview.acme-shop' });
    assert.equal(bad.status, 400);
    const badBody = await bad.text();
    assert.match(badBody, /Enter the address of your app/);
    assert.match(badBody, /value="preview.acme-shop"/, 'the typed URL is kept');
    assert.equal(calls.length, 1, 'no run for a bad URL');

    fail = new ToolInputError('No tests found. Add *.qa.md files under qa/.');
    assert.match(await (await post('/cases/contact-form/run', { url: 'https://x.test' })).text(), /No tests found/);
    fail = new Error('spawn claude ENOENT at /secret/path');
    const hidden = await (await post('/cases/contact-form/run', { url: 'https://x.test' })).text();
    assert.match(hidden, /The run could not start/);
    assert.doesNotMatch(hidden, /secret\/path/, 'operator detail stays in the log');
    assert.ok(logs.some((l) => l.includes('/secret/path')));

    assert.equal((await post('/cases/no-such-case/run', { url: 'https://x.test' })).status, 404);
    writeFileSync(join(root, '.kaas-qa', 'runs', 'run-ghost.json'), JSON.stringify({ schema: 'run.v1', id: 'run-ghost', trigger: 'manual', target_url: 'http://x', commit: 'abcdef0', cache_mode: 'replay', started_at: '2026-11-20T00:00:00Z', ended_at: '2026-11-20T00:00:01Z', cases: [{ test_id: 'ghost', status: 'passed' }] }));
    assert.match(await (await post('/cases/ghost/run', { url: 'https://x.test' })).text(), /no test file in qa\//);
  } finally {
    server.close();
  }
});

test('other pages keep the read-only CSP with form-action none', async () => {
  const { server, base } = await serve(demoRoot);
  try {
    const r = await fetch(`${base}/runs`);
    assert.match(r.headers.get('content-security-policy') ?? '', /form-action 'none'/);
    const c = await fetch(`${base}/cases`);
    assert.match(c.headers.get('content-security-policy') ?? '', /form-action 'self'/);
  } finally {
    server.close();
  }
});

test('the case CSS uses only ui tokens that exist and no raw colours', () => {
  const tokens = readFileSync(new URL('../src/dashboard/vendor/ui/tokens.css', import.meta.url), 'utf8');
  const used = [...CASES_CSS.matchAll(/var\((--ui-[a-z0-9-]+)\)/g)].map((m) => m[1] as string);
  assert.ok(used.length > 10);
  for (const t of used) assert.ok(tokens.includes(`${t}:`), `${t} is a ui token`);
  assert.doesNotMatch(CASES_CSS, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
});

test('every case screen in the screenshot list renders', () => {
  for (const s of CASE_SCREENS.filter((x) => !x.empty)) assert.equal(get(demo, s.path).status, 200, s.name);
});
