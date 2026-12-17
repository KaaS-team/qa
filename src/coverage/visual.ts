/** Visual regression: baseline screenshot per step, pixel diff with threshold and masks, approve command. */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Rect } from './config.ts';
import type { Finding } from './findings.ts';
import { decodePng, encodePng } from './png.ts';
import type { Raster } from './png.ts';

export interface DiffOptions {
  pixelThreshold: number;
  masks: Rect[];
  /** Ignore a changed pixel whose colour sits next to it in the other image: antialiased edges and 1px shifts. */
  antialias?: boolean;
}

export interface DiffResult {
  width: number;
  height: number;
  sizeMismatch: boolean;
  /** Pixels that differ beyond the threshold and are not masked. */
  changed: number;
  /** changed divided by the pixels outside the masks. */
  ratio: number;
  /** Changed pixels in red over a faded copy of the baseline. */
  diff: Raster;
}

function masked(masks: Rect[], x: number, y: number): boolean {
  return masks.some((m) => x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height);
}

function distance(a: number[], b: number[]): number {
  return Math.max(...a.map((v, i) => Math.abs(v - (b[i] ?? 0)))) / 255;
}

/** True when some pixel in the 3x3 block around (x, y) of `img` is within `threshold` of `colour`. */
function nearby(img: Raster, x: number, y: number, colour: number[], threshold: number): boolean {
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= img.width || ny >= img.height) continue;
      const o = (ny * img.width + nx) * 4;
      if (distance([img.data[o] ?? 0, img.data[o + 1] ?? 0, img.data[o + 2] ?? 0, img.data[o + 3] ?? 0], colour) <= threshold) return true;
    }
  }
  return false;
}

export function diffImages(base: Raster, actual: Raster, opts: DiffOptions): DiffResult {
  const width = Math.max(base.width, actual.width);
  const height = Math.max(base.height, actual.height);
  const sizeMismatch = base.width !== actual.width || base.height !== actual.height;
  const data = new Uint8Array(width * height * 4);
  let changed = 0;
  let counted = 0;
  const px = (r: Raster, x: number, y: number): number[] | undefined => {
    if (x >= r.width || y >= r.height) return undefined;
    const o = (y * r.width + x) * 4;
    return [r.data[o] ?? 0, r.data[o + 1] ?? 0, r.data[o + 2] ?? 0, r.data[o + 3] ?? 0];
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      const a = px(base, x, y);
      const b = px(actual, x, y);
      const faded = a ?? [255, 255, 255, 255];
      data.set([255 - Math.round((255 - (faded[0] ?? 0)) * 0.3), 255 - Math.round((255 - (faded[1] ?? 0)) * 0.3), 255 - Math.round((255 - (faded[2] ?? 0)) * 0.3), 255], o);
      if (masked(opts.masks, x, y)) {
        data.set([160, 160, 255, 255], o);
        continue;
      }
      counted++;
      // A pixel present in only one image counts as changed.
      const dist = a && b ? distance(a, b) : 1;
      if (dist > opts.pixelThreshold && !(opts.antialias && a && b && nearby(base, x, y, b, opts.pixelThreshold) && nearby(actual, x, y, a, opts.pixelThreshold))) {
        changed++;
        data.set([255, 0, 0, 255], o);
      }
    }
  }
  return { width, height, sizeMismatch, changed, ratio: counted === 0 ? 0 : changed / counted, diff: { width, height, data } };
}

export interface VisualPaths {
  baseline: string;
  actual: string;
  diff: string;
}

export function visualPaths(root: string): VisualPaths {
  return { baseline: join(root, 'baseline'), actual: join(root, 'actual'), diff: join(root, 'diff') };
}

/** Step names become file names, so keep them to one safe path segment. */
export function stepFile(step: string): string {
  const safe = step.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+/, '').slice(0, 120);
  if (!safe) throw new Error('step name is empty after cleaning');
  return `${safe}.png`;
}

export type StepStatus = 'match' | 'changed' | 'new';

export interface StepResult {
  step: string;
  status: StepStatus;
  ratio: number;
  changed: number;
  sizeMismatch: boolean;
  diffPath?: string;
}

export interface CompareOptions extends DiffOptions {
  maxDiffRatio: number;
}

/** Compares one screenshot to its baseline. A step with no baseline is `new` and never fails. */
export function compareStep(root: string, step: string, png: Uint8Array, opts: CompareOptions): StepResult {
  const p = visualPaths(root);
  const file = stepFile(step);
  mkdirSync(p.actual, { recursive: true });
  writeFileSync(join(p.actual, file), png);
  const basePath = join(p.baseline, file);
  if (!existsSync(basePath)) return { step, status: 'new', ratio: 0, changed: 0, sizeMismatch: false };
  const r = diffImages(decodePng(readFileSync(basePath)), decodePng(png), opts);
  if (!r.sizeMismatch && r.ratio <= opts.maxDiffRatio) return { step, status: 'match', ratio: r.ratio, changed: r.changed, sizeMismatch: false };
  mkdirSync(p.diff, { recursive: true });
  const diffPath = join(p.diff, file);
  writeFileSync(diffPath, encodePng(r.diff));
  return { step, status: 'changed', ratio: r.ratio, changed: r.changed, sizeMismatch: r.sizeMismatch, diffPath };
}

/** Compares every screenshot in the actual folder. */
export function compareAll(root: string, opts: CompareOptions): StepResult[] {
  const p = visualPaths(root);
  if (!existsSync(p.actual)) return [];
  return readdirSync(p.actual)
    .filter((f) => f.endsWith('.png'))
    .sort()
    .map((f) => compareStep(root, f.slice(0, -4), readFileSync(join(p.actual, f)), opts));
}

/** Promotes actual screenshots to baselines. No names means every one. Returns the steps approved. */
export function approveBaselines(root: string, names: string[] = []): string[] {
  const p = visualPaths(root);
  if (!existsSync(p.actual)) return [];
  const wanted = names.length ? new Set(names.map(stepFile)) : undefined;
  const files = readdirSync(p.actual).filter((f) => f.endsWith('.png') && (!wanted || wanted.has(f)));
  if (wanted) {
    const missing = [...wanted].filter((f) => !files.includes(f));
    if (missing.length) throw new Error(`no actual screenshot for: ${missing.join(', ')}`);
  }
  mkdirSync(p.baseline, { recursive: true });
  for (const f of files) copyFileSync(join(p.actual, f), join(p.baseline, f));
  return files.map((f) => f.slice(0, -4));
}

export function visualFindings(flow: string, results: StepResult[], blocking = true): Finding[] {
  return results
    .filter((r) => r.status === 'changed')
    .map((r) => ({
      kind: 'visual' as const,
      flow,
      blocking,
      message: r.sizeMismatch ? `step "${r.step}" changed size` : `step "${r.step}" differs from its baseline in ${(r.ratio * 100).toFixed(2)}% of pixels`,
      ...(r.diffPath ? { evidenceRef: r.diffPath } : {}),
    }));
}
