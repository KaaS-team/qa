// Runs list and run detail (ticket B02): the API routes the pages read, the pure page model, and the page sources
// against the CSP. Runs without Astro or a browser; web.yml builds the pages.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { routeApi } from '../src/dashboard/api/index.ts';
import { langfuseTraceUrl } from '../src/dashboard/api/routes/runs-view.ts';
import { fileUrl } from '../src/dashboard/api/routes/runs-case.ts';
import { createStore, route, seedDemo } from '../src/dashboard/index.ts';
import { traceIdFor } from '../src/observe/index.ts';
import {
  ago,
  casePath,
  detailFrom,
  detailHref,
  duration,
  emptyText,
  filterQuery,
  filtersFrom,
  nameOf,
  pickCase,
  posterOf,
  pickStep,
  runsApiPath,
  runViewPath,
  safeHref,
  shareUrl,
  tone,
  type CaseBody,
  type RunsBody,
  type RunViewBody,
  type StepView,
} from '../web/src/components/runs/model.ts';

const root = mkdtempSync(join(tmpdir(), 'kaas-web-runs-'));
seedDemo(root);
const store = createStore(root);
const get = async <T>(path: string) => {
  const r = await routeApi(store, 'GET', path);
  return { status: r.status, body: r.body as T };
};

test('/api/v1/runs keeps the A18 fields and adds outcome, mode, commit and duration, newest first', async () => {
  const { status, body } = await get<RunsBody>('/api/v1/runs');
  assert.equal(status, 200);
  assert.ok(body.runs.length >= 2);
  assert.equal(body.total, body.runs.length);
  for (const r of body.runs) {
    for (const k of ['id', 'status', 'trigger', 'target_url', 'started_at', 'ended_at', 'total', 'passed', 'failed']) assert.ok(k in r, `run row has ${k}`);
    assert.ok(['passed', 'failed', 'running', 'cancelled'].includes(r.outcome), r.outcome);
    assert.match(r.commit, /^[0-9a-f]{7,40}$/);
    assert.equal(typeof r.mode, 'string');
    assert.ok(Array.isArray(r.tests));
  }
  const starts = body.runs.map((r) => r.started_at);
  assert.deepEqual(starts, [...starts].sort().reverse());
  const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
  assert.equal(sum(body.facets.outcome), body.total);
  assert.equal(sum(body.facets.trigger), body.total);
});

test('/api/v1/runs filters by outcome, trigger, mode, search and limit', async () => {
  const all = (await get<RunsBody>('/api/v1/runs')).body;
  const failed = (await get<RunsBody>('/api/v1/runs?outcome=failed')).body;
  assert.ok(failed.runs.length > 0 && failed.runs.length < all.runs.length);
  assert.ok(failed.runs.every((r) => r.outcome === 'failed'));
  assert.equal(failed.total, all.total, 'total counts every run, not the filtered ones');
  const trig = all.runs[0]!.trigger;
  assert.ok((await get<RunsBody>(`/api/v1/runs?trigger=${trig}`)).body.runs.every((r) => r.trigger === trig));
  assert.equal((await get<RunsBody>('/api/v1/runs?mode=voice')).body.runs.length, 0);
  const one = all.runs[1]!;
  const byId = (await get<RunsBody>(`/api/v1/runs?q=${one.id.toUpperCase()}`)).body.runs;
  assert.deepEqual(byId.map((r) => r.id), [one.id]);
  const byTest = (await get<RunsBody>(`/api/v1/runs?q=${one.tests[0]}`)).body.runs;
  assert.ok(byTest.some((r) => r.id === one.id));
  assert.equal((await get<RunsBody>('/api/v1/runs?limit=1')).body.runs.length, 1);
  assert.equal((await get<RunsBody>('/api/v1/runs?limit=nope')).body.runs.length, all.runs.length);
});

test('/api/v1/runs/:id/view lists cases with what broke, and the trace link only when Langfuse is configured', async () => {
  const run = store.runs().find((r) => r.cases.some((c) => c.status === 'failed'))!;
  const off = await get<RunViewBody>(`/api/v1/runs/${run.id}/view`);
  assert.equal(off.status, 200);
  assert.equal(off.body.run.id, run.id);
  assert.equal(off.body.cases.length, run.cases.length);
  const bad = off.body.cases.find((c) => c.status === 'failed')!;
  assert.ok(bad.what_broke && bad.what_broke.length > 0);
  assert.ok(off.body.cases.filter((c) => c.status === 'passed').every((c) => c.what_broke === null));
  assert.ok(off.body.cases.some((c) => c.has_evidence));
  assert.deepEqual(off.body.trace, { id: run.trace_id ?? null, url: null });

  const cfg = join(root, 'kaas-qa.config.json');
  writeFileSync(cfg, JSON.stringify({ observe: { langfuse: { host: 'https://lf.example.test/', publicKeyFile: 'pk', secretKeyFile: 'sk' } } }));
  try {
    const on = (await get<RunViewBody>(`/api/v1/runs/${run.id}/view`)).body;
    const id = run.trace_id ?? traceIdFor(run.id);
    assert.deepEqual(on.trace, { id, url: `https://lf.example.test/trace/${id}` });
    assert.doesNotMatch(JSON.stringify(on), /"pk"|"sk"/, 'no key file names in the body');
  } finally {
    writeFileSync(cfg, '{}');
  }
  assert.equal((await get(`/api/v1/runs/nope/view`)).status, 404);
});

test('langfuseTraceUrl accepts only plain http(s) hosts and safe trace ids', () => {
  assert.equal(langfuseTraceUrl('https://cloud.langfuse.com', 'abc123'), 'https://cloud.langfuse.com/trace/abc123');
  assert.equal(langfuseTraceUrl('https://lf.test/base//', 'abc'), 'https://lf.test/base/trace/abc');
  assert.equal(langfuseTraceUrl('javascript:alert(1)', 'abc'), null);
  assert.equal(langfuseTraceUrl('https://user:pw@lf.test', 'abc'), null);
  assert.equal(langfuseTraceUrl('https://lf.test', '../x'), null);
  assert.equal(langfuseTraceUrl(undefined, 'abc'), null);
  assert.equal(langfuseTraceUrl('https://lf.test', undefined), null);
  assert.equal(langfuseTraceUrl('not a url', 'abc'), null);
});

test('/api/v1/runs/:id/cases/:test returns steps, screenshots, logs and a video the dashboard will serve', async () => {
  const run = store.runs().find((r) => r.cases.some((c) => c.status === 'failed' && store.evidence(r.id, c.test_id)))!;
  const c = run.cases.find((x) => x.status === 'failed')!;
  const { status, body } = await get<CaseBody>(`/api/v1/runs/${run.id}/cases/${c.test_id}`);
  assert.equal(status, 200);
  assert.equal(body.case.status, 'failed');
  assert.ok(body.what_broke);
  assert.ok(body.steps.length > 0);
  assert.deepEqual(body.steps.map((s) => s.index), [...body.steps.map((s) => s.index)].sort((a, b) => a - b));
  const bundle = store.evidence(run.id, c.test_id)!.bundle;
  for (const s of body.steps) {
    const src = bundle.steps.find((x) => x.index === s.index)!;
    assert.equal(s.text, src.text);
    assert.deepEqual(s.console, src.console);
    assert.deepEqual(s.network, src.network);
    assert.equal(s.errors, src.console.filter((x) => x.level === 'error').length + src.network.filter((n) => (n.status ?? 0) >= 400).length);
  }
  assert.ok(body.steps.some((s) => s.errors > 0), 'the failing step counts its errors');
  // Every file link is one the dashboard's /files route serves.
  const urls = [body.video_url, body.trace_url, ...body.steps.map((s) => s.screenshot_url)].filter((u): u is string => !!u);
  assert.ok(urls.length > 0);
  for (const u of urls) assert.equal(route(store, 'GET', u).status, 200, u);
  assert.equal((await get(`/api/v1/runs/${run.id}/cases/nope`)).status, 404);
  assert.equal((await get(`/api/v1/runs/nope/cases/${c.test_id}`)).status, 404);
  assert.equal(fileUrl('r 1', 't&2', 'a/b c.png'), '/files?run=r+1&test=t%262&path=a%2Fb+c.png');
  // The player opens on the first step's screen, never a blank or a loading frame.
  assert.ok(body.video_url, 'the failing demo case has a recording');
  assert.equal(posterOf(body), body.steps[0]!.screenshot_url);
  assert.equal(posterOf({ steps: [] }), null);
});

test('the demo recording is drawn at 1280 by 800, so the player never stretches a thumbnail', () => {
  // WebM stores the size as EBML PixelWidth (0xB0) and PixelHeight (0xBA), each a 2-byte value here.
  const webm = readFileSync(new URL('../src/dashboard/demo-video.webm', import.meta.url));
  assert.ok(webm.includes(Buffer.from([0xb0, 0x82, 0x05, 0x00])), 'PixelWidth 1280');
  assert.ok(webm.includes(Buffer.from([0xba, 0x82, 0x03, 0x20])), 'PixelHeight 800');
  const detail = readFileSync(new URL('../web/src/components/runs/detail.ts', import.meta.url), 'utf8');
  assert.match(detail, /h\('video', \{[^}]*poster: posterOf\(body\)/, 'the run detail video sets its poster');
  assert.equal(fileUrl('r', 't', undefined), null);
});

test('filters come from the URL, drop unknown values and give one canonical query', () => {
  const f = filtersFrom('?mode=web&q=%20checkout%20&outcome=failed&trigger=bogus');
  assert.deepEqual(f, { outcome: 'failed', trigger: '', mode: 'web', q: 'checkout' });
  assert.equal(filterQuery(f), '?outcome=failed&mode=web&q=checkout');
  assert.equal(runsApiPath(f), 'runs?outcome=failed&mode=web&q=checkout');
  assert.equal(filterQuery(filtersFrom('')), '');
  assert.equal(emptyText(filtersFrom(''), 0).title, 'No runs yet');
  assert.equal(emptyText(f, 3).title, 'No runs match');
});

test('detail links and share links round-trip the run, case, step and tab', () => {
  const s = { run: 'run 42/x', test: 'checkout&card', step: 4, tab: 'network' as const };
  const href = detailHref(s);
  assert.equal(href, '/runs/run/?id=run+42%2Fx&case=checkout%26card&step=4&tab=network');
  assert.deepEqual(detailFrom(href.split('?')[1]!), s);
  assert.equal(shareUrl('https://qa.acme.test/', s), `https://qa.acme.test${href}`);
  assert.equal(detailHref({ run: 'r', step: 2 }), '/runs/run/?id=r', 'a step needs a case');
  assert.deepEqual(detailFrom('?id=r&step=-1&tab=evil'), { run: 'r', test: '', step: null, tab: 'console' });
  assert.equal(runViewPath('a/b'), 'runs/a%2Fb/view');
  assert.equal(casePath('a', 'b/c'), 'runs/a/cases/b%2Fc');
});

test('the detail page opens the case and step that matter first', () => {
  const c = (test_id: string, status: string, has_evidence = true) => ({ test_id, status, duration_ms: 1, cache_hit: null, what_broke: null, has_evidence });
  const cases = [c('a', 'passed'), c('b', 'failed', false), c('d', 'error'), c('e', 'failed')];
  assert.equal(pickCase(cases, 'a'), 'a');
  assert.equal(pickCase(cases, 'zzz'), 'd', 'first failure with evidence');
  assert.equal(pickCase([c('a', 'passed', false), c('b', 'passed')], ''), 'b');
  assert.equal(pickCase([], ''), '');
  const st = (index: number, errors = 0): StepView => ({ index, text: `s${index}`, started_at: '', duration_ms: 1, screenshot_url: null, console: [], network: [], errors });
  assert.equal(pickStep([st(0), st(1, 2), st(2)], null), 1);
  assert.equal(pickStep([st(0), st(1)], null), 1, 'no error: the last step');
  assert.equal(pickStep([st(0), st(1)], 0), 0);
  assert.equal(pickStep([st(0), st(1)], 9), 1);
  assert.equal(pickStep([], 0), null);
});

test('words, times and links read right and stay safe', () => {
  assert.equal(tone('passed'), 'ok');
  assert.equal(tone('error'), 'bad');
  assert.equal(tone('running'), 'warn');
  assert.equal(tone('cancelled'), 'mute');
  assert.equal(nameOf('pr'), 'Pull request');
  assert.equal(nameOf('llm-eval'), 'LLM eval');
  assert.equal(nameOf('schedule'), 'Schedule');
  assert.equal(duration(450), '450 ms');
  assert.equal(duration(2500), '2.5 s');
  assert.equal(duration(14_000), '14 s');
  assert.equal(duration(125_000), '2 min 5 s');
  assert.equal(duration(null), '');
  const now = Date.parse('2026-12-17T12:00:00Z');
  assert.equal(ago('2026-12-17T11:59:30Z', now), 'just now');
  assert.equal(ago('2026-12-17T11:00:00Z', now), '1 h ago');
  assert.equal(ago('2026-11-01T00:00:00Z', now), '2026-11-01');
  assert.equal(ago('nope', now), '');
  assert.equal(safeHref('/files?run=a'), '/files?run=a');
  assert.equal(safeHref('https://x.test/a'), 'https://x.test/a');
  assert.equal(safeHref('javascript:alert(1)'), null);
  assert.equal(safeHref('//evil.test/x'), null);
  assert.equal(safeHref('data:text/html,x'), null);
});

test('the runs pages render through text nodes, with no inline style or script, and the detail page is not a nav item', () => {
  const dir = 'web/src/components/runs';
  const dom = readFileSync(join(dir, 'dom.ts'), 'utf8');
  assert.match(dom, /createTextNode/);
  assert.match(dom, /safeHref\(/);
  for (const f of ['dom.ts', 'list.ts', 'detail.ts']) {
    const src = readFileSync(join(dir, f), 'utf8');
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\.style\./, `${f} writes markup or inline style`);
  }
  for (const f of [join(dir, 'RunsList.astro'), join(dir, 'RunDetail.astro'), 'web/src/pages/runs/index.astro', 'web/src/pages/runs/run/index.astro']) {
    const src = readFileSync(f, 'utf8');
    assert.doesNotMatch(src, /\sstyle\s*=|is:inline|define:vars/, f);
    for (const s of src.matchAll(/<script\b([^>]*)>/g)) assert.match(s[1] ?? '', /\bsrc=/, `${f}: script with no src`);
  }
  assert.match(readFileSync('web/src/pages/runs/index.astro', 'utf8'), /export const nav = \{ label: 'Runs', order: 20, icon: 'play' \}/);
  assert.doesNotMatch(readFileSync('web/src/pages/runs/run/index.astro', 'utf8'), /export const nav/);
});
