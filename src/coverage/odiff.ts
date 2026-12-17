/**
 * Screenshot diffs through the odiff binary, found with resolveTool. When odiff is not installed the built-in
 * pixel diff in ./visual.ts runs instead, with the same threshold, antialias and ignore-region options.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { resolveTool, runTool, ToolMissing } from '../modes/tool.ts';
import type { Rect } from './config.ts';
import { decodePng, encodePng } from './png.ts';
import type { Raster } from './png.ts';
import { diffImages } from './visual.ts';

export interface EngineOptions {
  pixelThreshold: number;
  antialias: boolean;
  /** Regions ignored in this comparison. */
  ignore: Rect[];
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface EngineResult {
  engine: 'odiff' | 'pixel';
  sizeMismatch: boolean;
  changed: number;
  /** Share of changed pixels, 0 to 1. */
  ratio: number;
  /** The smallest box around every changed pixel, when it is known. */
  box?: Box;
  /** Why odiff did not run, when the pixel diff stood in for it. */
  fallback?: string;
}

/** odiff's --ignore takes inclusive corners: x1:y1-x2:y2. Empty regions are dropped. */
export function odiffArgs(base: string, actual: string, diff: string, opts: EngineOptions): string[] {
  const args = [base, actual, diff, `--threshold=${opts.pixelThreshold}`, '--diff-mask', '--fail-on-layout', '--parsable-stdout'];
  if (opts.antialias) args.push('--antialiasing');
  const regions = opts.ignore.filter((r) => r.width > 0 && r.height > 0).map((r) => `${r.x}:${r.y}-${r.x + r.width - 1}:${r.y + r.height - 1}`);
  if (regions.length) args.push(`--ignore=${regions.join(',')}`);
  return args;
}

/** The box around every pixel the diff marks: opaque in an odiff mask, pure red in the pixel diff. */
export function changedBox(img: Raster, isChanged: (r: number, g: number, b: number, a: number) => boolean): Box | undefined {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const o = (y * img.width + x) * 4;
      if (!isChanged(img.data[o] ?? 0, img.data[o + 1] ?? 0, img.data[o + 2] ?? 0, img.data[o + 3] ?? 0)) continue;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  }
  return x1 < 0 ? undefined : { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

/** Exit codes from odiff: 0 same, 21 layout (size) differs, 22 pixels differ. Anything else is a failure. */
export async function runOdiff(bin: string, base: string, actual: string, diff: string, opts: EngineOptions, env: NodeJS.ProcessEnv = process.env): Promise<EngineResult> {
  mkdirSync(dirname(diff), { recursive: true });
  const r = await runTool(bin, odiffArgs(base, actual, diff, opts), { timeoutMs: 120_000, env });
  if (r.timedOut) throw new Error('odiff timed out');
  if (r.code === 0) return { engine: 'odiff', sizeMismatch: false, changed: 0, ratio: 0 };
  if (r.code === 21) return { engine: 'odiff', sizeMismatch: true, changed: 0, ratio: 1 };
  if (r.code !== 22) throw new Error(`odiff exited ${r.code}: ${(r.stderr || r.stdout).trim().slice(0, 300)}`);
  const m = /(\d+);(\d+(?:\.\d+)?)/.exec(r.stdout);
  if (!m) throw new Error(`odiff printed no diff count: ${r.stdout.trim().slice(0, 200)}`);
  let box: Box | undefined;
  try {
    if (existsSync(diff)) box = changedBox(decodePng(readFileSync(diff)), (_r, _g, _b, a) => a > 0);
  } catch {
    box = undefined;
  }
  return { engine: 'odiff', sizeMismatch: false, changed: Number(m[1]), ratio: Number(m[2]) / 100, ...(box ? { box } : {}) };
}

/** The built-in diff: writes the diff image only when something changed. */
export function pixelDiff(base: string, actual: string, diff: string, opts: EngineOptions): EngineResult {
  const r = diffImages(decodePng(readFileSync(base)), decodePng(readFileSync(actual)), { pixelThreshold: opts.pixelThreshold, masks: opts.ignore, antialias: opts.antialias });
  if (r.changed > 0 || r.sizeMismatch) {
    mkdirSync(dirname(diff), { recursive: true });
    writeFileSync(diff, encodePng(r.diff));
  } else rmSync(diff, { force: true });
  const box = changedBox(r.diff, (red, g, b) => red === 255 && g === 0 && b === 0);
  return { engine: 'pixel', sizeMismatch: r.sizeMismatch, changed: r.changed, ratio: r.ratio, ...(box ? { box } : {}) };
}

/** odiff when installed, the pixel diff when it is not. Other odiff errors are real errors and are thrown. */
export async function diffFiles(base: string, actual: string, diff: string, opts: EngineOptions, env: NodeJS.ProcessEnv = process.env): Promise<EngineResult> {
  let bin: string;
  try {
    bin = resolveTool('odiff', env);
  } catch (e) {
    if (!(e instanceof ToolMissing)) throw e;
    return { ...pixelDiff(base, actual, diff, opts), fallback: e.message };
  }
  return runOdiff(bin, base, actual, diff, opts, env);
}
