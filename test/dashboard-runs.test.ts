// Run and case result pages: the run page leads with what broke, the case page replays every step with
// its screenshot and result, the video carries step captions, console, network and trace sit in tabs,
// and every state (failed, passed, running, queued, unreadable, missing, empty) says so in plain words.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { EvidenceV1 } from '../src/contracts/index.ts';
import { createStore, route, type Store } from '../src/dashboard/index.ts';
import { captionsVtt } from '../src/dashboard/pages/evidence.ts';
import { actualFrom, pathOf, stepStates, stepStrip } from '../src/dashboard/pages/run-parts.ts';
import { seedStates } from '../src/dashboard/pages/run-screens.ts';

const root = mkdtempSync(join(tmpdir(), 'kaas-dash-runs-'));
seedStates(root);
const store = createStore(root);
const get = (s: Store, url: string) => {
  const r = route(s, 'GET', url);
  return { status: r.status, body: String(r.body), type: r.type };
};
const CASE = '/runs/run-0042/cases/checkout-card';

const SCREENS = [
  '/runs/run-0042',
  '/runs/run-0043',
  '/runs/run-0040',
  '/runs/run-0038',
  CASE,
  `${CASE}?step=2`,
  `${CASE}?tab=network`,
  `${CASE}?tab=trace`,
  `${CASE}?view=video`,
  '/runs/run-0040/cases/login-email',
  '/runs/run-0040/cases/login-email?view=video',
  '/runs/run-0043/cases/login-email',
  '/runs/run-0043/cases/search-products',
  '/runs/run-0039/cases/login-email',
  '/runs/run-0039/cases/checkout-card?step=2',
];

test('every run and case screen renders with one h1, no script, no inline style', () => {
  for (const url of SCREENS) {
    const r = get(store, url);
    assert.equal(r.status, 200, url);
    assert.equal(r.body.match(/<h1>/g)?.length, 1, `${url}: one h1`);
    assert.doesNotMatch(r.body, /<script|style="/i, `${url}: no script, no inline style`);
  }
});

test('customer copy has no em dashes and never names a model, tokens or spend', () => {
  for (const url of SCREENS) {
    const text = get(store, url).body.replace(/<[^>]+>/g, ' ');
    assert.doesNotMatch(text, new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`), `${url}: no em or en dash`);
    assert.doesNotMatch(text, /\b(claude|anthropic|opus|sonnet|haiku|gpt|tokens?|spend|cost)\b/i, `${url}: no model, token or spend words`);
  }
});

test('the run page leads with what broke: the failing step, expected against actual, and the issue', () => {
  const body = get(store, '/runs/run-0042').body;
  assert.match(body, /What broke <span class="ui-muted ui-num">1 of 4<\/span>/);
  assert.match(body, /<h2 id="broke-checkout-card">A shopper pays by card<\/h2>/);
  assert.match(body, /Step 5 of 5: Confirm the order/);
  assert.match(body, /<dt>Expected<\/dt><dd><ul><li>Step 5 completes: Confirm the order\.<\/li><li>The order confirmation shows an order number<\/li>/);
  assert.match(body, /<dt>Actual<\/dt><dd class="dash-broke-actual">The payment request failed with status 502/);
  assert.match(body, /POST \/api\/payments\?…<\/span> answered 502/);
  assert.doesNotMatch(body, /session=redacted/);
  assert.match(body, /href="\/issues\/issue-1">checkout-card fails at payment<\/a>/);
  assert.match(body, /Open replay/);
  // Failures sort first in the case table, and each row carries a step strip in words.
  const rows = [...body.matchAll(/<tr( data-status="fail")?><td( class="ui-wrap")?><a href="\/runs\/run-0042\/cases\/([a-z-]+)"/g)].map((m) => m[3]);
  assert.equal(rows[0], 'checkout-card');
  assert.match(body, /4 of 5 steps passed, step 5 failed/);
  assert.match(body, /Pull request run on/);
});

test('the run page says when a run is still going, passed cleanly, or has no cases', () => {
  const running = get(store, '/runs/run-0043').body;
  assert.match(running, /This run is still going/);
  assert.match(running, /1 of 3 cases have finished/);
  const passed = get(store, '/runs/run-0040').body;
  assert.doesNotMatch(passed, /id="run-broke-h"/);
  assert.match(passed, /Nothing broke/);
  assert.match(get(store, '/runs/run-0038').body, /This run has no cases/);
  assert.equal(get(store, '/runs/run-9999').status, 404);
});

test('the case page replays each step with its plain English action, screenshot and result', () => {
  const body = get(store, CASE).body;
  assert.match(body, /<h1>A shopper pays by card<\/h1>/);
  for (const [n, text] of [[1, 'Open the home page'], [3, 'Go to checkout'], [5, 'Confirm the order']] as const) {
    assert.match(body, new RegExp(`Step ${n}: </span>${text}`));
    assert.match(body, new RegExp(`checkout-card-step-${n}\\.png`));
  }
  assert.equal(body.match(/<li data-status="pass">/g)?.length, 4, 'four steps passed');
  assert.equal(body.match(/<li data-status="fail">/g)?.length, 1, 'one step failed');
  // The failing step is chosen by default and is on the stage.
  assert.match(body, /<h2 id="stage-h">Step 5: Confirm the order<\/h2>/);
  assert.match(body, /alt="The page after step 5: Confirm the order"/);
  assert.match(body, /rel="prev" href="\/runs\/run-0042\/cases\/checkout-card\?step=4"/);
  assert.match(body, /aria-disabled="true">Next step/);
  assert.match(body, /Step 5 of 5/);
  // What broke sits on top with the issue link.
  assert.match(body, /<h2 id="broke-checkout-card">What broke<\/h2>/);
  assert.match(body, /href="\/issues\/issue-1"/);
});

test('choosing a step moves the stage and keeps the open tab', () => {
  const body = get(store, `${CASE}?step=2&tab=network`).body;
  assert.match(body, /<h2 id="stage-h">Step 2: Add the blue mug to the cart<\/h2>/);
  assert.match(body, /rel="next" href="\/runs\/run-0042\/cases\/checkout-card\?step=3&amp;tab=network"/);
  assert.match(body, /aria-current="page">Network/);
  // An out of range step falls back to the failing one.
  assert.match(get(store, `${CASE}?step=99`).body, /<h2 id="stage-h">Step 5: Confirm the order/);
  assert.match(get(store, `${CASE}?step=abc&tab=nope`).body, /aria-current="page">Console/);
});

test('console, network and trace tabs show the evidence bundle for the chosen step', () => {
  const con = get(store, CASE).body;
  assert.match(con, /Console, 1 error/);
  assert.match(con, /data-status="fail"><time>[0-9:]+<\/time> error TypeError: card\.validate is not a function/);
  const net = get(store, `${CASE}?tab=network`).body;
  assert.match(net, /Network, 1 failed/);
  assert.match(net, /data-status="fail">502/);
  assert.match(net, /Scrubbed/);
  const trace = get(store, `${CASE}?tab=trace`).body;
  assert.match(trace, /Download trace/);
  assert.match(trace, /npx playwright show-trace checkout-card\.trace\.zip/);
  assert.match(trace, /Step timing/);
  assert.match(trace, /<strong>Confirm the order<\/strong>/);
  assert.match(get(store, '/runs/run-0040/cases/login-email?step=1').body, /No console output|info  navigated/);
});

test('the video view plays the recording with a caption per step', () => {
  const body = get(store, `${CASE}?view=video`).body;
  assert.match(body, /<video controls preload="metadata" src="\/files\?run=run-0042&amp;test=checkout-card&amp;path=checkout-card\.webm"/);
  assert.match(body, /<track kind="captions" srclang="en" label="Steps" src="\/runs\/run-0042\/cases\/checkout-card\/captions\.vtt" default>/);
  const file = route(store, 'GET', '/files?run=run-0042&test=checkout-card&path=checkout-card.webm');
  assert.equal(file.status, 200);
  assert.equal(file.type, 'video/webm');
  const vtt = get(store, '/runs/run-0042/cases/checkout-card/captions.vtt');
  assert.equal(vtt.status, 200);
  assert.match(vtt.type, /text\/vtt/);
  assert.match(vtt.body, /^WEBVTT\n\n1\n00:00:00\.000 --> 00:00:00\.300\nStep 1: Open the home page\n/);
  assert.equal(get(store, '/runs/run-0042/cases/nope/captions.vtt').status, 404);
  assert.match(get(store, '/runs/run-0040/cases/login-email?view=video').body, /No video for this case/);
});

test('a passed case shows every step passed and no failure panel', () => {
  const body = get(store, '/runs/run-0040/cases/login-email').body;
  assert.doesNotMatch(body, /What broke/);
  assert.equal(body.match(/<li data-status="pass">/g)?.length, 3);
  assert.match(body, /<h2 id="stage-h">Step 1: Open the sign in page<\/h2>/);
});

test('running, queued, unreadable, missing and empty cases each say what is going on', () => {
  const running = get(store, '/runs/run-0043/cases/login-email').body;
  assert.match(running, /Running now/);
  assert.match(running, /class="dash-skeleton" aria-hidden="true"/);
  assert.match(get(store, '/runs/run-0043/cases/search-products').body, /Waiting to start/);
  assert.match(get(store, '/runs/run-0039/cases/login-email').body, /could not be read/);
  assert.match(get(store, '/runs/run-0039/cases/checkout-card?step=2').body, /The screenshot file is missing/);
  assert.equal(get(store, '/runs/run-0042/cases/nope').status, 404);

  const r2 = mkdtempSync(join(tmpdir(), 'kaas-dash-runs-empty-'));
  seedStates(r2);
  const file = join(r2, '.kaas-qa', 'evidence', 'run-0040', 'contact-form.json');
  writeFileSync(file, JSON.stringify({ schema: 'evidence.v1', run_id: 'run-0040', test_id: 'contact-form', steps: [] }));
  const s2 = createStore(r2);
  assert.match(get(s2, '/runs/run-0040/cases/contact-form').body, /No steps were recorded/);
  assert.match(get(s2, '/runs/run-0040').body, /3 steps, none recorded/);
});

test('hostile step text and messages render as text', () => {
  const r3 = mkdtempSync(join(tmpdir(), 'kaas-dash-runs-xss-'));
  seedStates(r3);
  const file = join(r3, '.kaas-qa', 'evidence', 'run-0042', 'checkout-card.json');
  const b: EvidenceV1 = { schema: 'evidence.v1', run_id: 'run-0042', test_id: 'checkout-card', steps: [{ index: 0, text: '<img src=x onerror=alert(1)>', started_at: '2026-11-26T15:00:00.000Z', duration_ms: 5, console: [{ level: 'error', text: '"><b>x</b>' }], network: [] }] };
  writeFileSync(file, JSON.stringify(b));
  const body = get(createStore(r3), CASE).body;
  assert.doesNotMatch(body, /<img src=x/);
  assert.doesNotMatch(body, /<b>x<\/b>/);
  assert.match(body, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(captionsVtt({ ...b, steps: [{ ...b.steps[0]!, text: 'a --> b\nc' }] }), /Step 1: a -> b c/);
});

test('step states, the strip, actual text and paths', () => {
  const steps = [0, 1, 2].map((index) => ({ index, text: `s${index}`, started_at: '2026-11-26T15:00:00.000Z', duration_ms: 1, console: [], network: [] }));
  assert.deepEqual(stepStates({ test_id: 't', status: 'failed' }, steps).map((s) => s.status), ['pass', 'pass', 'fail']);
  assert.deepEqual(stepStates({ test_id: 't', status: 'running' }, steps).map((s) => s.status), ['pass', 'pass', 'wait']);
  assert.deepEqual(stepStates({ test_id: 't', status: 'passed' }, steps).map((s) => s.status), ['pass', 'pass', 'pass']);
  assert.deepEqual(stepStates({ test_id: 't', status: 'skipped' }, steps).map((s) => s.status), ['', '', '']);
  assert.match(String(stepStrip({ test_id: 't', status: 'failed' }, steps, 5)), /2 of 5 steps passed, step 3 failed/);
  assert.match(String(stepStrip({ test_id: 't', status: 'queued' }, undefined)), /None recorded/);
  assert.equal(actualFrom('Step 2, "Search for mug": the results list was empty.'), 'The results list was empty.');
  assert.equal(actualFrom('plain words'), 'Plain words');
  assert.equal(actualFrom(undefined), undefined);
  assert.equal(pathOf('https://x.test/a/b?token=1'), '/a/b?…');
  assert.equal(pathOf('not a url?x=1'), 'not a url');
});
