// Visual regression: baselines, thresholds, masks, approve.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { approveBaselines, compareStep, decodePng, diffImages, encodePng, stepFile, visualFindings } from '../../src/coverage/index.ts';
import type { Raster } from '../../src/coverage/index.ts';

function solid(w: number, h: number, rgba: [number, number, number, number]): Raster {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set(rgba, i * 4);
  return { width: w, height: h, data };
}
function paint(img: Raster, x0: number, y0: number, w: number, h: number, rgba: [number, number, number, number]): Raster {
  const data = Uint8Array.from(img.data);
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) data.set(rgba, (y * img.width + x) * 4);
  return { ...img, data };
}
const opts = { pixelThreshold: 0.1, masks: [], maxDiffRatio: 0 };

test('png round trip keeps pixels', () => {
  const img = paint(solid(7, 5, [10, 20, 30, 255]), 1, 1, 2, 2, [200, 0, 0, 255]);
  const back = decodePng(encodePng(img));
  assert.equal(back.width, 7);
  assert.deepEqual([...back.data], [...img.data]);
});

test('identical images match and a changed block is counted', () => {
  const a = solid(10, 10, [255, 255, 255, 255]);
  assert.equal(diffImages(a, a, opts).changed, 0);
  const b = paint(a, 0, 0, 5, 2, [0, 0, 0, 255]);
  const r = diffImages(a, b, opts);
  assert.equal(r.changed, 10);
  assert.equal(r.ratio, 0.1);
});

test('a change under the pixel threshold is ignored', () => {
  const a = solid(4, 4, [100, 100, 100, 255]);
  const b = solid(4, 4, [110, 100, 100, 255]);
  assert.equal(diffImages(a, b, opts).changed, 0);
  assert.equal(diffImages(a, b, { ...opts, pixelThreshold: 0.01 }).changed, 16);
});

test('a mask hides a changed region', () => {
  const a = solid(10, 10, [255, 255, 255, 255]);
  const b = paint(a, 2, 2, 3, 3, [0, 0, 0, 255]);
  const r = diffImages(a, b, { ...opts, masks: [{ x: 0, y: 0, width: 6, height: 6 }] });
  assert.equal(r.changed, 0);
});

test('a size change is a mismatch', () => {
  const r = diffImages(solid(4, 4, [0, 0, 0, 255]), solid(4, 6, [0, 0, 0, 255]), opts);
  assert.equal(r.sizeMismatch, true);
  assert.equal(r.changed, 8);
});

test('step flow: new, match, changed, approve, match again', () => {
  const root = mkdtempSync(join(tmpdir(), 'kaas-visual-'));
  const white = encodePng(solid(8, 8, [255, 255, 255, 255]));
  const dark = encodePng(paint(solid(8, 8, [255, 255, 255, 255]), 0, 0, 8, 4, [0, 0, 0, 255]));
  const o = { ...opts, maxDiffRatio: 0.01 };
  assert.equal(compareStep(root, 'home page', white, o).status, 'new');
  assert.equal(approveBaselines(root, ['home page']).length, 1);
  assert.equal(compareStep(root, 'home page', white, o).status, 'match');
  const changed = compareStep(root, 'home page', dark, o);
  assert.equal(changed.status, 'changed');
  assert.ok(changed.diffPath && existsSync(changed.diffPath));
  const findings = visualFindings('checkout', [changed]);
  assert.equal(findings.length, 1);
  assert.equal(findings[0]?.blocking, true);
  approveBaselines(root);
  assert.equal(compareStep(root, 'home page', dark, o).status, 'match');
});

test('approve names a missing step and step names stay one path segment', () => {
  const root = mkdtempSync(join(tmpdir(), 'kaas-visual-'));
  mkdirSync(join(root, 'actual'), { recursive: true });
  assert.throws(() => approveBaselines(root, ['nope']), /no actual screenshot/);
  assert.equal(stepFile('../../etc/passwd'), 'etc-passwd.png');
});
