/**
 * Visual mode end to end: diff every actual screenshot against its baseline (odiff or the pixel fallback), ask the
 * model to label each diff over the threshold as intended, bug or noise, and store each one as a finding.v1 with
 * mode `visual`. Approving a step promotes its screenshot to the baseline and resolves its open finding.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { FindingV1 } from '../contracts/index.ts';
import { readFindings, writeFindings } from '../modes/findings.ts';
import type { ModelClient } from '../runner/model.ts';
import type { CoverageConfig } from './config.ts';
import { diffFiles, type Box, type EngineResult } from './odiff.ts';
import { approveBaselines, stepFile, visualPaths } from './visual.ts';

export const TRIAGE_LABELS = ['intended', 'bug', 'noise'] as const;
export type TriageLabel = (typeof TRIAGE_LABELS)[number];

export interface Triage {
  label: TriageLabel;
  reason: string;
}

export interface VisualStep {
  step: string;
  status: 'match' | 'changed' | 'new';
  engine?: EngineResult['engine'];
  ratio: number;
  changed: number;
  sizeMismatch: boolean;
  box?: Box;
  diffPath?: string;
  triage?: Triage;
  /** Why the model could not label this diff. */
  triageError?: string;
}

export const TRIAGE_SYSTEM =
  'You triage visual regression diffs for a QA tool. Label each diff "intended" (a deliberate design or content change), ' +
  '"bug" (broken layout, missing or overlapping content, wrong colours) or "noise" (rendering jitter, fonts, antialiasing, ' +
  'timestamps). Reply with JSON only: {"label": "intended" | "bug" | "noise", "reason": "<one line>"}.';

export const TRIAGE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['label', 'reason'],
  properties: { label: { enum: [...TRIAGE_LABELS] }, reason: { type: 'string', minLength: 1 } },
};

/** The prompt holds only numbers and the step name, so a recording keyed by it stays stable across runs. */
export function triagePrompt(s: Pick<VisualStep, 'step' | 'ratio' | 'changed' | 'sizeMismatch' | 'box'>, size?: { width: number; height: number }): string {
  const lines = [
    `Step: ${s.step}`,
    s.sizeMismatch ? 'The screenshot changed size.' : `Changed pixels: ${s.changed} (${(s.ratio * 100).toFixed(2)}% of the compared area).`,
  ];
  if (s.box) lines.push(`Changed region: x=${s.box.x} y=${s.box.y} width=${s.box.width} height=${s.box.height}.`);
  if (size) lines.push(`Screenshot size: ${size.width}x${size.height}.`);
  lines.push('Label this diff.');
  return lines.join('\n');
}

/** Reads the model's reply. Tolerates a fenced block; rejects any label outside the three. */
export function parseTriage(text: string): Triage {
  const m = /\{[\s\S]*\}/.exec(text);
  if (!m) throw new Error('triage reply holds no JSON object');
  const o = JSON.parse(m[0]) as { label?: unknown; reason?: unknown };
  if (typeof o.label !== 'string' || !(TRIAGE_LABELS as readonly string[]).includes(o.label)) throw new Error(`triage label must be intended, bug or noise, not ${JSON.stringify(o.label)}`);
  const reason = typeof o.reason === 'string' ? o.reason.split('\n')[0]!.trim() : '';
  if (!reason) throw new Error('triage reply has no reason');
  return { label: o.label as TriageLabel, reason: reason.slice(0, 240) };
}

export async function triageStep(model: ModelClient, s: VisualStep): Promise<Triage> {
  const r = await model.complete({ system: TRIAGE_SYSTEM, prompt: triagePrompt(s), schema: TRIAGE_SCHEMA });
  return parseTriage(r.text);
}

export interface VisualRunOptions {
  /** Called once, and only when some step changed and triage is on. */
  model?: () => ModelClient | Promise<ModelClient>;
  env?: NodeJS.ProcessEnv;
}

/** Diffs every screenshot in the actual folder. New steps (no baseline) never fail. */
export async function compareVisual(root: string, cfg: CoverageConfig['visual'], opts: VisualRunOptions = {}): Promise<VisualStep[]> {
  const p = visualPaths(root);
  if (!existsSync(p.actual)) return [];
  const out: VisualStep[] = [];
  for (const file of readdirSync(p.actual).filter((f) => f.endsWith('.png')).sort()) {
    const step = file.slice(0, -4);
    const base = join(p.baseline, file);
    if (!existsSync(base)) {
      out.push({ step, status: 'new', ratio: 0, changed: 0, sizeMismatch: false });
      continue;
    }
    const ignore = [...cfg.masks, ...cfg.ignore.filter((r) => stepFile(r.step) === file).map(({ x, y, width, height }) => ({ x, y, width, height }))];
    const diffPath = join(p.diff, file);
    const r = await diffFiles(base, join(p.actual, file), diffPath, { pixelThreshold: cfg.pixelThreshold, antialias: cfg.antialias, ignore }, opts.env);
    const over = r.sizeMismatch || r.ratio > cfg.maxDiffRatio;
    out.push({
      step,
      status: over ? 'changed' : 'match',
      engine: r.engine,
      ratio: r.ratio,
      changed: r.changed,
      sizeMismatch: r.sizeMismatch,
      ...(r.box ? { box: r.box } : {}),
      ...(over && existsSync(diffPath) ? { diffPath } : {}),
    });
  }
  const changed = out.filter((s) => s.status === 'changed');
  if (cfg.triage && changed.length && opts.model) {
    let model: ModelClient | undefined;
    try {
      model = await opts.model();
    } catch (e) {
      for (const s of changed) s.triageError = e instanceof Error ? e.message : String(e);
    }
    if (model) {
      for (const s of changed) {
        try {
          s.triage = await triageStep(model, s);
        } catch (e) {
          s.triageError = e instanceof Error ? e.message : String(e);
        }
      }
    }
  }
  return out;
}

const SEVERITY: Record<TriageLabel, FindingV1['severity']> = { bug: 'major', intended: 'info', noise: 'minor' };

export function visualFingerprint(step: string): string {
  return `visual:${stepFile(step).slice(0, -4)}`;
}

/** One finding.v1 per changed step. An untriaged diff is major: a person has to look at it. */
export function visualFindingsV1(runId: string, root: string, cwd: string, steps: VisualStep[]): FindingV1[] {
  const rel = (p: string) => relative(cwd, p) || p;
  const p = visualPaths(root);
  return steps
    .filter((s) => s.status === 'changed')
    .map((s) => {
      const file = stepFile(s.step);
      const what = s.sizeMismatch ? `Step "${s.step}" changed size` : `Step "${s.step}" differs from its baseline in ${(s.ratio * 100).toFixed(2)}% of pixels`;
      const label = s.triage ? `, triaged as ${s.triage.label}` : '';
      const detail = s.triage ? `${s.triage.label}: ${s.triage.reason}` : `not triaged${s.triageError ? `: ${s.triageError}` : ''}`;
      const id = `visual-${createHash('sha256').update(file).digest('hex').slice(0, 12)}`;
      return {
        schema: 'finding.v1' as const,
        id,
        run_id: runId,
        mode: 'visual' as const,
        kind: 'visual-change',
        severity: s.triage ? SEVERITY[s.triage.label] : 'major',
        title: `${what}${label}.`,
        detail,
        fingerprint: visualFingerprint(s.step),
        evidence_refs: [...(s.diffPath ? [rel(s.diffPath)] : []), rel(join(p.actual, file)), rel(join(p.baseline, file))],
      };
    });
}

/** Promotes screenshots to baselines and marks each approved step's open visual findings resolved. */
export function approveVisual(cwd: string, root: string, names: string[] = []): { approved: string[]; resolved: string[] } {
  const approved = approveBaselines(root, names);
  const prints = new Set(approved.map(visualFingerprint));
  const open = readFindings(cwd).filter((f) => f.mode === 'visual' && prints.has(f.fingerprint) && (f.status ?? 'open') === 'open');
  writeFindings(cwd, open.map((f) => ({ ...f, status: 'resolved' as const })));
  return { approved, resolved: open.map((f) => `${f.run_id}/${f.id}`) };
}

/** A file-safe run id from the clock. */
export function visualRunId(now: Date = new Date()): string {
  return `visual-${now.toISOString().replace(/[:.]/g, '-')}`;
}
