// A09 visual mode: odiff through resolveTool, the pixel fallback, model triage, finding.v1 output, approve.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import {
  compareVisual,
  DEFAULTS,
  diffFiles,
  diffImages,
  encodePng,
  odiffArgs,
  parseCoverageConfig,
  parseTriage,
  runCoverage,
  triagePrompt,
  TRIAGE_SCHEMA,
} from '../src/coverage/index.ts';
import type { Raster } from '../src/coverage/index.ts';
import { readFindings } from '../src/modes/index.ts';
import { RecordedModelClient } from './fakes/recorded-model.ts';

type Rgba = [number, number, number, number];
const WHITE: Rgba = [255, 255, 255, 255];
const BLACK: Rgba = [0, 0, 0, 255];

function solid(w: number, h: number, rgba: Rgba): Raster {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set(rgba, i * 4);
  return { width: w, height: h, data };
}
function paint(img: Raster, x0: number, y0: number, w: number, h: number, rgba: Rgba): Raster {
  const data = Uint8Array.from(img.data);
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) data.set(rgba, (y * img.width + x) * 4);
  return { ...img, data };
}

/** An env with no odiff anywhere: an empty PATH and no override. */
function noOdiff(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: mkdtempSync(join(tmpdir(), 'kaas-empty-')) };
  delete env.KAAS_QA_ODIFF_BIN;
  return env;
}

/** A fake odiff on PATH. It logs its arguments and answers with the exit code and stdout the test sets. */
function fakeOdiff(code: number, stdout: string): { env: NodeJS.ProcessEnv; log: string } {
  const dir = mkdtempSync(join(tmpdir(), 'kaas-odiff-'));
  const log = join(dir, 'args.json');
  const bin = join(dir, 'odiff');
  writeFileSync(
    bin,
    `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)));\nprocess.stdout.write(${JSON.stringify(stdout)});\nprocess.exit(${code});\n`,
  );
  chmodSync(bin, 0o755);
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH ?? ''}` };
  delete env.KAAS_QA_ODIFF_BIN;
  return { env, log };
}

/** A project with one approved baseline and a changed actual screenshot: top half turned black. */
function project(extra: Record<string, unknown> = {}): { cwd: string; root: string } {
  const cwd = mkdtempSync(join(tmpdir(), 'kaas-a09-'));
  const root = join(cwd, 'shots');
  mkdirSync(join(root, 'baseline'), { recursive: true });
  mkdirSync(join(root, 'actual'), { recursive: true });
  writeFileSync(join(root, 'baseline', 'home.png'), encodePng(solid(8, 8, WHITE)));
  writeFileSync(join(root, 'actual', 'home.png'), encodePng(paint(solid(8, 8, WHITE), 0, 0, 8, 4, BLACK)));
  writeFileSync(join(cwd, 'kaas-qa.config.json'), JSON.stringify({ coverage: { visual: { dir: 'shots', ...extra } } }));
  return { cwd, root };
}

const HOME_PROMPT = triagePrompt({ step: 'home', ratio: 0.5, changed: 32, sizeMismatch: false, box: { x: 0, y: 0, width: 8, height: 4 } });

test('the fallback pixel diff runs when odiff is absent', async () => {
  const { cwd, root } = project();
  const r = await diffFiles(join(root, 'baseline', 'home.png'), join(root, 'actual', 'home.png'), join(root, 'diff', 'home.png'), { pixelThreshold: 0.1, antialias: true, ignore: [] }, noOdiff());
  assert.equal(r.engine, 'pixel');
  assert.match(r.fallback ?? '', /odiff is not installed/);
  assert.equal(r.changed, 32);
  assert.deepEqual(r.box, { x: 0, y: 0, width: 8, height: 4 });
  assert.ok(existsSync(join(root, 'diff', 'home.png')));
  const out = await runCoverage(['visual', 'compare', '--no-triage'], cwd, { env: noOdiff() });
  assert.equal(out.code, 1);
  assert.ok(out.lines.includes('odiff is not installed; used the built-in pixel diff'));
});

test('odiff runs from PATH with threshold, antialiasing and ignore regions', async () => {
  const { cwd } = project({ antialias: true, pixelThreshold: 0.2, masks: [{ x: 0, y: 0, width: 2, height: 1 }], ignore: [{ step: 'home', x: 4, y: 5, width: 3, height: 2 }, { step: 'other', x: 0, y: 0, width: 1, height: 1 }] });
  const fake = fakeOdiff(22, '12;18.75\n');
  const out = await runCoverage(['visual', 'compare', '--no-triage'], cwd, { env: fake.env });
  const args = JSON.parse(readFileSync(fake.log, 'utf8')) as string[];
  assert.ok(args.includes('--threshold=0.2'));
  assert.ok(args.includes('--antialiasing'));
  assert.ok(args.includes('--ignore=0:0-1:0,4:5-6:6'), args.join(' '));
  const step = (out.data as { results: Array<{ engine: string; changed: number; ratio: number; status: string }> }).results[0]!;
  assert.deepEqual([step.engine, step.changed, step.ratio, step.status], ['odiff', 12, 0.1875, 'changed']);
  assert.equal(out.code, 1);
});

test('odiff exit codes: same, layout change, and a real failure', async () => {
  const { root } = project();
  const files = [join(root, 'baseline', 'home.png'), join(root, 'actual', 'home.png'), join(root, 'diff', 'home.png')] as const;
  const o = { pixelThreshold: 0.1, antialias: false, ignore: [] };
  assert.equal((await diffFiles(...files, o, fakeOdiff(0, '').env)).changed, 0);
  assert.equal((await diffFiles(...files, o, fakeOdiff(21, '').env)).sizeMismatch, true);
  await assert.rejects(diffFiles(...files, o, fakeOdiff(2, 'boom').env), /odiff exited 2/);
  assert.deepEqual(odiffArgs('a', 'b', 'c', { ...o, ignore: [{ x: 1, y: 1, width: 0, height: 4 }] }).includes('--antialiasing'), false);
});

test('each diff over the threshold gets a model label written as a visual finding', async () => {
  const { cwd } = project();
  const model = new RecordedModelClient({ [HOME_PROMPT]: '{"label": "bug", "reason": "The header block went black."}' });
  const out = await runCoverage(['visual', 'compare'], cwd, { env: noOdiff(), model: () => model, now: new Date('2026-12-17T10:00:00Z') });
  assert.equal(out.code, 1);
  assert.equal(model.calls.length, 1);
  assert.deepEqual(model.calls[0]?.schema, TRIAGE_SCHEMA);
  assert.match(out.lines[0] ?? '', /changed home \(50\.00% differ\): bug, The header block went black\./);
  const [f, ...more] = readFindings(cwd);
  assert.equal(more.length, 0);
  assert.equal(f?.mode, 'visual');
  assert.equal(f?.kind, 'visual-change');
  assert.equal(f?.severity, 'major');
  assert.equal(f?.detail, 'bug: The header block went black.');
  assert.equal(f?.fingerprint, 'visual:home');
  assert.deepEqual(f?.evidence_refs, [join('shots', 'diff', 'home.png'), join('shots', 'actual', 'home.png'), join('shots', 'baseline', 'home.png')]);
});

test('labels map to severity, and a bad reply leaves the diff untriaged and major', async () => {
  for (const [label, severity] of [['intended', 'info'], ['noise', 'minor']] as const) {
    const { cwd } = project();
    const model = new RecordedModelClient({ [HOME_PROMPT]: `\`\`\`json\n{"label": "${label}", "reason": "why"}\n\`\`\`` });
    await runCoverage(['visual', 'compare'], cwd, { env: noOdiff(), model: () => model });
    assert.equal(readFindings(cwd)[0]?.severity, severity);
  }
  const { cwd } = project();
  const model = new RecordedModelClient({ [HOME_PROMPT]: '{"label": "maybe", "reason": "unsure"}' });
  const out = await runCoverage(['visual', 'compare'], cwd, { env: noOdiff(), model: () => model });
  assert.match(out.lines[0] ?? '', /not triaged, triage label must be intended, bug or noise/);
  assert.equal(readFindings(cwd)[0]?.severity, 'major');
  assert.throws(() => parseTriage('no json'), /no JSON/);
  assert.throws(() => parseTriage('{"label": "bug"}'), /no reason/);
  assert.deepEqual(parseTriage('{"label": "noise", "reason": "fonts\\nmore"}'), { label: 'noise', reason: 'fonts' });
});

test('no model is loaded when nothing changed or triage is off', async () => {
  const { cwd, root } = project();
  writeFileSync(join(root, 'actual', 'home.png'), encodePng(solid(8, 8, WHITE)));
  let loaded = 0;
  const model = () => {
    loaded++;
    return new RecordedModelClient({});
  };
  assert.equal((await runCoverage(['visual', 'compare'], cwd, { env: noOdiff(), model })).code, 0);
  const steps = await compareVisual(join(cwd, 'shots'), { ...DEFAULTS.visual, triage: false }, { env: noOdiff(), model });
  assert.equal(steps[0]?.status, 'match');
  assert.equal(loaded, 0);
  assert.equal((await runCoverage(['visual', 'compare', '--bogus'], cwd)).code, 1);
});

test('approving a diff promotes the new baseline and resolves its finding', async () => {
  const { cwd, root } = project();
  const model = new RecordedModelClient({ [HOME_PROMPT]: '{"label": "intended", "reason": "New dark header."}' });
  assert.equal((await runCoverage(['visual', 'compare'], cwd, { env: noOdiff(), model: () => model })).code, 1);
  const approved = await runCoverage(['visual', 'approve', 'home'], cwd);
  assert.deepEqual(approved.lines, ['approved home']);
  assert.deepEqual(readFileSync(join(root, 'baseline', 'home.png')), readFileSync(join(root, 'actual', 'home.png')));
  assert.deepEqual(readFindings(cwd).map((f) => f.status), ['resolved']);
  const again = await runCoverage(['visual', 'compare'], cwd, { env: noOdiff(), model: () => model });
  assert.equal(again.code, 0);
  assert.equal(model.calls.length, 1);
});

test('fallback antialias ignores a one-pixel edge shift but not a new block', () => {
  const base = paint(solid(10, 10, WHITE), 2, 2, 4, 4, BLACK);
  const shifted = paint(solid(10, 10, WHITE), 3, 2, 4, 4, BLACK);
  assert.equal(diffImages(base, shifted, { pixelThreshold: 0.1, masks: [] }).changed, 8);
  assert.equal(diffImages(base, shifted, { pixelThreshold: 0.1, masks: [], antialias: true }).changed, 0);
  const block = paint(base, 7, 7, 3, 3, BLACK);
  assert.equal(diffImages(base, block, { pixelThreshold: 0.1, masks: [], antialias: true }).changed, 9);
});

test('a per-step ignore region hides a change in that step only', async () => {
  const { root } = project({ ignore: [{ step: 'home', x: 0, y: 0, width: 8, height: 4 }] });
  const cfg = { ...DEFAULTS.visual, triage: false };
  const masked = await compareVisual(root, { ...cfg, ignore: [{ step: 'home', x: 0, y: 0, width: 8, height: 4 }] }, { env: noOdiff() });
  assert.equal(masked[0]?.status, 'match');
  const other = await compareVisual(root, { ...cfg, ignore: [{ step: 'cart', x: 0, y: 0, width: 8, height: 4 }] }, { env: noOdiff() });
  assert.equal(other[0]?.status, 'changed');
});

test('config: antialias, triage and ignore have defaults and are validated', () => {
  const cfg = parseCoverageConfig({});
  assert.deepEqual([cfg.visual.antialias, cfg.visual.triage, cfg.visual.ignore], [true, true, []]);
  assert.throws(() => parseCoverageConfig({ visual: { ignore: [{ x: 0, y: 0, width: 1, height: 1 }] } }), /visual\.ignore/);
  assert.throws(() => parseCoverageConfig({ visual: { masks: [{ x: -1, y: 0, width: 1, height: 1 }] } }), /visual\.masks/);
});
