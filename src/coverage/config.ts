/** Coverage config: thresholds for visual, a11y, performance and the persona matrix, with defaults. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type Impact = 'minor' | 'moderate' | 'serious' | 'critical';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Viewport {
  name: string;
  width: number;
  height: number;
}

export interface CoverageConfig {
  visual: {
    /** Per-channel colour distance, 0 to 1, above which a pixel counts as changed. */
    pixelThreshold: number;
    /** Share of changed pixels, 0 to 1, above which a step fails. */
    maxDiffRatio: number;
    /** Regions ignored in every screenshot, such as ads or clocks. */
    masks: Rect[];
    /** Regions ignored in one step's screenshot only. */
    ignore: Array<Rect & { step: string }>;
    /** Ignore antialiased edges and one-pixel shifts. */
    antialias: boolean;
    /** Ask the model to label each diff over the threshold as intended, bug or noise. */
    triage: boolean;
    dir: string;
  };
  a11y: { failOn: Impact };
  performance: { lcpMs: number; cls: number; ttfbMs: number; maxConsoleErrors: number };
  matrix: {
    locales: string[];
    textScales: number[];
    directions: Array<'ltr' | 'rtl'>;
    viewports: Viewport[];
    personas: string[];
    concurrency: number;
  };
}

export const DEFAULTS: CoverageConfig = {
  visual: { pixelThreshold: 0.1, maxDiffRatio: 0, masks: [], ignore: [], antialias: true, triage: true, dir: '.kaas-qa/visual' },
  a11y: { failOn: 'serious' },
  performance: { lcpMs: 2500, cls: 0.1, ttfbMs: 800, maxConsoleErrors: 0 },
  matrix: {
    locales: ['en-US'],
    textScales: [1],
    directions: ['ltr'],
    viewports: [{ name: 'desktop', width: 1280, height: 720 }],
    personas: ['default'],
    concurrency: 2,
  },
};

type Json = Record<string, unknown>;

function merge<T>(base: T, over: unknown): T {
  if (over === undefined || over === null) return base;
  if (base !== null && typeof base === 'object' && !Array.isArray(base)) {
    if (typeof over !== 'object' || Array.isArray(over)) return base;
    const out: Json = { ...(base as Json) };
    for (const [k, v] of Object.entries(over as Json)) if (k in out) out[k] = merge(out[k], v);
    return out as T;
  }
  // Arrays and scalars replace the default when the type matches.
  return Array.isArray(base) === Array.isArray(over) && typeof base === typeof over ? (over as T) : base;
}

export function parseCoverageConfig(raw: unknown): CoverageConfig {
  const cfg = merge(DEFAULTS, raw);
  const errs: string[] = [];
  const { visual, performance, matrix } = cfg;
  if (!(visual.pixelThreshold >= 0 && visual.pixelThreshold <= 1)) errs.push('visual.pixelThreshold must be between 0 and 1');
  if (!(visual.maxDiffRatio >= 0 && visual.maxDiffRatio <= 1)) errs.push('visual.maxDiffRatio must be between 0 and 1');
  const badRect = (r: unknown) => {
    const o = r as Partial<Rect> | null;
    return !o || typeof o !== 'object' || ![o.x, o.y, o.width, o.height].every((n) => typeof n === 'number' && Number.isInteger(n) && n >= 0);
  };
  if (visual.masks.some(badRect)) errs.push('visual.masks entries need whole, non-negative x, y, width and height');
  if (visual.ignore.some((r) => badRect(r) || typeof r.step !== 'string' || !r.step)) errs.push('visual.ignore entries need a step and whole, non-negative x, y, width and height');
  if (!['minor', 'moderate', 'serious', 'critical'].includes(cfg.a11y.failOn)) errs.push('a11y.failOn must be minor, moderate, serious or critical');
  if (!(performance.lcpMs > 0 && performance.ttfbMs > 0 && performance.cls >= 0)) errs.push('performance thresholds must be positive');
  if (!(matrix.concurrency >= 1)) errs.push('matrix.concurrency must be at least 1');
  if (matrix.locales.length === 0 || matrix.viewports.length === 0 || matrix.textScales.length === 0 || matrix.directions.length === 0 || matrix.personas.length === 0) {
    errs.push('every matrix axis needs at least one value');
  }
  if (errs.length) throw new Error(`invalid coverage config: ${errs.join('; ')}`);
  return cfg;
}

/** Reads the `coverage` key of kaas-qa.config.json in `cwd`; absent file or key gives the defaults. */
export function loadCoverageConfig(cwd: string): CoverageConfig {
  const file = join(cwd, 'kaas-qa.config.json');
  if (!existsSync(file)) return DEFAULTS;
  const json = JSON.parse(readFileSync(file, 'utf8')) as Json;
  return parseCoverageConfig(json.coverage);
}
