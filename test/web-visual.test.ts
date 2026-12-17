// B11 Visual review: the /api/v1/visual routes read the visual folder and its findings (triage label, status, the
// approve command, images as data URLs), and the page model filters, labels and picks views. Runs with no browser
// and no Astro install; web.yml builds the page.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { encodePng, runCoverage, triagePrompt, type Raster } from '../src/coverage/index.ts';
import { routeApi } from '../src/dashboard/api/index.ts';
import { triageOf } from '../src/dashboard/api/routes/visual.ts';
import type { Store } from '../src/dashboard/data.ts';
import {
  chipFor,
  findingLine,
  filterCount,
  filterSteps,
  overlayOpacity,
  pickView,
  stepFromHash,
  stepHash,
  summary,
  viewsFor,
  why,
  type ReviewDetail,
  type ReviewList,
  type ReviewStep,
} from '../web/src/components/visual/model.ts';
import { RecordedModelClient } from './fakes/recorded-model.ts';

type Rgba = [number, number, number, number];
function img(w: number, h: number, rgba: Rgba, box?: [number, number, number, number], fill: Rgba = [0, 0, 0, 255]): Raster {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set(rgba, i * 4);
  if (box) for (let y = box[1]; y < box[1] + box[3]; y++) for (let x = box[0]; x < box[0] + box[2]; x++) data.set(fill, (y * w + x) * 4);
  return { width: w, height: h, data };
}
const WHITE: Rgba = [255, 255, 255, 255];

/** A workspace with four steps: home and cart changed, about matches, signup is new. odiff is kept off PATH. */
function workspace(): { cwd: string; store: Store; env: NodeJS.ProcessEnv } {
  const cwd = mkdtempSync(join(tmpdir(), 'kaas-web-visual-'));
  const dir = join(cwd, '.kaas-qa/visual');
  for (const d of ['baseline', 'actual']) mkdirSync(join(dir, d), { recursive: true });
  const put = (d: string, step: string, r: Raster) => writeFileSync(join(dir, d, `${step}.png`), encodePng(r));
  put('baseline', 'home', img(4, 4, WHITE));
  put('actual', 'home', img(4, 4, WHITE, [0, 0, 4, 2]));
  put('baseline', 'cart', img(4, 4, WHITE));
  put('actual', 'cart', img(4, 4, WHITE, [0, 0, 1, 1]));
  put('baseline', 'about', img(4, 4, WHITE));
  put('actual', 'about', img(4, 4, WHITE));
  put('actual', 'signup', img(4, 4, WHITE));
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: mkdtempSync(join(tmpdir(), 'kaas-empty-')) };
  delete env.KAAS_QA_ODIFF_BIN;
  // routeApi reads only store.root for these routes.
  return { cwd, store: { root: cwd } as Store, env };
}

const prompt = (step: string, changed: number, box: string) =>
  triagePrompt({ step, ratio: changed / 16, changed, sizeMismatch: false, box: Object.fromEntries(box.split(',').map((kv) => kv.split('=')).map(([k, v]) => [k, Number(v)])) as never });

async function compared() {
  const w = workspace();
  const model = new RecordedModelClient({
    [prompt('home', 8, 'x=0,y=0,width=4,height=2')]: '{"label": "bug", "reason": "The header went black."}',
    [prompt('cart', 1, 'x=0,y=0,width=1,height=1')]: '{"label": "noise", "reason": "One pixel of antialiasing."}',
  });
  const out = await runCoverage(['visual', 'compare'], w.cwd, { env: w.env, model: () => model, now: new Date('2026-12-17T10:00:00Z') });
  assert.equal(out.code, 1, out.lines.join('\n'));
  assert.equal(model.calls.length, 2, 'both changed steps were triaged');
  return w;
}

test('/api/v1/visual lists changed steps first with their triage label, then new, then matching', async () => {
  const { store } = await compared();
  const r = await routeApi(store, 'GET', '/api/v1/visual');
  assert.equal(r.status, 200);
  const body = r.body as ReviewList;
  assert.deepEqual(
    body.steps.map((s) => [s.step, s.status, s.triage?.label]),
    [
      ['cart', 'changed', 'noise'],
      ['home', 'changed', 'bug'],
      ['signup', 'new', undefined],
      ['about', 'match', undefined],
    ],
  );
  const home = body.steps[1]!;
  assert.equal(home.triage?.reason, 'The header went black.');
  assert.equal(home.finding?.status, 'open');
  assert.equal(home.finding?.severity, 'major');
  assert.deepEqual(home.has, { baseline: true, actual: true, diff: true });
  assert.equal(home.approve, 'kaas-qa coverage visual approve home');
  assert.deepEqual(body.steps[2]!.has, { baseline: false, actual: true, diff: false });
  assert.deepEqual(body.counts, { changed: 2, new: 1, match: 1, intended: 0, bug: 1, noise: 1, untriaged: 0 });
});

test('/api/v1/visual/:step returns the screenshots as PNG data URLs and 404s anything else', async () => {
  const { cwd, store } = await compared();
  const r = await routeApi(store, 'GET', '/api/v1/visual/home');
  assert.equal(r.status, 200);
  const d = r.body as ReviewDetail;
  assert.equal(d.step.step, 'home');
  assert.deepEqual(Object.keys(d.images).sort(), ['actual', 'baseline', 'diff']);
  const actual = readFileSync(join(cwd, '.kaas-qa/visual/actual/home.png')).toString('base64');
  assert.equal(d.images.actual, `data:image/png;base64,${actual}`);
  assert.deepEqual(d.tooLarge, []);
  const fresh = (await routeApi(store, 'GET', '/api/v1/visual/signup')).body as ReviewDetail;
  assert.deepEqual(Object.keys(fresh.images), ['actual']);
  for (const bad of ['nope', '..%2Fbaseline%2Fhome', '.home', 'home.png', 'a%20b']) {
    assert.equal((await routeApi(store, 'GET', `/api/v1/visual/${bad}`)).status, 404, bad);
  }
});

test('approving a step with the command the route names moves it from changed to match', async () => {
  const { cwd, store } = await compared();
  const before = ((await routeApi(store, 'GET', '/api/v1/visual')).body as ReviewList).steps.find((s) => s.step === 'home')!;
  const [, , ...args] = before.approve.split(' ');
  assert.deepEqual(args, ['visual', 'approve', 'home']);
  assert.equal((await runCoverage(args, cwd)).code, 0);
  const after = ((await routeApi(store, 'GET', '/api/v1/visual')).body as ReviewList).steps.find((s) => s.step === 'home')!;
  assert.equal(after.status, 'match');
  assert.equal(after.triage, undefined);
  assert.equal(after.finding?.status, 'resolved');
});

test('an empty workspace lists no steps, and a broken config is a 500 with a reason', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'kaas-web-visual-empty-'));
  const store = { root: cwd } as Store;
  assert.deepEqual((await routeApi(store, 'GET', '/api/v1/visual')).body, { steps: [], counts: { changed: 0, new: 0, match: 0, intended: 0, bug: 0, noise: 0, untriaged: 0 } });
  assert.equal((await routeApi(store, 'GET', '/api/v1/visual/home')).status, 404);
  writeFileSync(join(cwd, 'kaas-qa.config.json'), '{"coverage": {"visual": {"pixelThreshold": 7}}}');
  const r = await routeApi(store, 'GET', '/api/v1/visual');
  assert.equal(r.status, 500);
  assert.match((r.body as { error: string }).error, /pixelThreshold/);
});

test('triageOf reads only the three labels back from a finding detail', () => {
  assert.deepEqual(triageOf('bug: The header went black.'), { label: 'bug', reason: 'The header went black.' });
  assert.equal(triageOf('not triaged: model down'), undefined);
  assert.equal(triageOf('maybe: unsure'), undefined);
  assert.equal(triageOf(undefined), undefined);
});

const step = (over: Partial<ReviewStep>): ReviewStep => ({
  step: 's',
  status: 'changed',
  has: { baseline: true, actual: true, diff: true },
  approve: 'kaas-qa coverage visual approve s',
  ...over,
});

test('the page model filters by status and label and gives each step one chip', () => {
  const steps = [
    step({ step: 'a', triage: { label: 'bug', reason: 'broken' } }),
    step({ step: 'b', triage: { label: 'intended', reason: 'redesign' } }),
    step({ step: 'c', triage: { label: 'noise', reason: 'fonts' } }),
    step({ step: 'd', finding: { id: 'x', run_id: 'r', severity: 'major', title: 't', detail: 'not triaged: model down', status: 'open' } }),
    step({ step: 'e', status: 'new' }),
    step({ step: 'f', status: 'match' }),
  ];
  const names = (f: Parameters<typeof filterSteps>[1]) => filterSteps(steps, f).map((s) => s.step).join('');
  assert.equal(names('todo'), 'abcde');
  assert.equal(names('bug'), 'a');
  assert.equal(names('intended'), 'b');
  assert.equal(names('noise'), 'c');
  assert.equal(names('untriaged'), 'd');
  assert.equal(names('new'), 'e');
  assert.equal(names('all'), 'abcdef');
  const list = { steps, counts: { changed: 4, new: 1, match: 1, intended: 1, bug: 1, noise: 1, untriaged: 1 } };
  assert.equal(filterCount(list, 'todo'), 5);
  assert.deepEqual(steps.map(chipFor), [
    { text: 'Bug', tone: 'bad' },
    { text: 'Intended', tone: 'info' },
    { text: 'Noise', tone: 'mute' },
    { text: 'Not triaged', tone: 'warn' },
    { text: 'New', tone: 'info' },
    { text: 'Matches', tone: 'ok' },
  ]);
  assert.equal(why(steps[0]!), 'broken');
  assert.equal(why(steps[3]!), 'not triaged: model down');
  assert.match(why(steps[4]!), /No baseline yet/);
  assert.equal(summary(list.counts), '5 to review: 4 changed, 1 new, 1 triaged as bug.');
  assert.equal(summary({ changed: 0, new: 0, match: 3, intended: 0, bug: 0, noise: 0, untriaged: 0 }), 'Every screenshot matches its baseline.');
});

test('side by side, overlay and diff are offered only when their images exist', () => {
  const all = { images: { baseline: 'b', actual: 'a', diff: 'd' } };
  assert.deepEqual(viewsFor(all), ['side', 'overlay', 'diff']);
  assert.deepEqual(viewsFor({ images: { actual: 'a' } }), ['side']);
  assert.deepEqual(viewsFor({ images: { baseline: 'b', actual: 'a' } }), ['side', 'overlay']);
  assert.deepEqual(viewsFor({ images: {} }), []);
  assert.equal(pickView(all, 'overlay'), 'overlay');
  assert.equal(pickView({ images: { actual: 'a' } }, 'overlay'), 'side');
  assert.equal(pickView({ images: {} }, 'side'), undefined);
  assert.equal(overlayOpacity('25'), 0.25);
  assert.equal(overlayOpacity(150), 1);
  assert.equal(overlayOpacity(-3), 0);
  assert.equal(overlayOpacity('x'), 0.5);
  assert.equal(stepFromHash(stepHash('check out')), 'check out');
  assert.equal(stepFromHash('#other'), undefined);
  assert.equal(stepFromHash('#step=%E0'), undefined);
});

test('the page draws with textContent only, keeps styles and script in files, and states approve is a CLI step', () => {
  const dir = 'web/src/components/visual';
  const script = readFileSync(join(dir, 'review.ts'), 'utf8');
  assert.doesNotMatch(script, /innerHTML|outerHTML|insertAdjacentHTML|setAttribute\('style'/);
  assert.match(script, /getJson<ReviewList>\('visual'\)/);
  const review = readFileSync(join(dir, 'Review.astro'), 'utf8');
  assert.match(review, /<script src="\.\/review\.ts"><\/script>/);
  const page = readFileSync('web/src/pages/visual/index.astro', 'utf8');
  assert.match(page, /import Review from '\.\.\/\.\.\/components\/visual\/Review\.astro'/);
  assert.match(script, /The web app is read only\. Run this in the repository/);
});

test('the finding line ends its title as a sentence before the run and severity', () => {
  assert.equal(findingLine({ title: 'The Pay button moved below the card form', run_id: 'run-0049', severity: 'major' }), 'The Pay button moved below the card form. Run run-0049, severity major.');
  assert.equal(findingLine({ title: 'Totals are wrong!', run_id: 'run-1', severity: 'minor' }), 'Totals are wrong! Run run-1, severity minor.');
  const review = readFileSync(new URL('../web/src/components/visual/review.ts', import.meta.url), 'utf8');
  assert.match(review, /findingLine\(s\.finding\)/, 'the review page builds the line with findingLine');
});
