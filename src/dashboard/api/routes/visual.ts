/**
 * `/api/v1/visual`: every screenshot step in the visual folder with its review state, for the web app's Visual
 * review page (ticket B11). A step is `new` with no baseline, `changed` while its latest visual finding is open, and
 * `match` otherwise. The triage label comes from that finding. The API is read only, so approving a baseline is the
 * CLI command each step carries. `visual-step.ts` reuses the helpers here for one step with its images.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { FindingV1 } from '../../../contracts/index.ts';
import { loadCoverageConfig } from '../../../coverage/config.ts';
import { TRIAGE_LABELS, visualFingerprint, type Triage, type TriageLabel } from '../../../coverage/triage.ts';
import { visualPaths } from '../../../coverage/visual.ts';
import { readFindings } from '../../../modes/findings.ts';
import type { ApiRoute } from '../types.ts';

export type ReviewStatus = 'changed' | 'new' | 'match';

export interface VisualReviewStep {
  step: string;
  status: ReviewStatus;
  /** The model's label, when the latest diff was triaged. */
  triage?: Triage;
  finding?: Pick<FindingV1, 'id' | 'run_id' | 'severity' | 'title' | 'detail'> & { status: NonNullable<FindingV1['status']> };
  has: { baseline: boolean; actual: boolean; diff: boolean };
  /** The command that promotes this step's actual screenshot to its baseline. */
  approve: string;
}

/** The visual folder from kaas-qa.config.json, resolved inside the workspace. */
export function visualRoot(cwd: string): string {
  return resolve(cwd, loadCoverageConfig(cwd).visual.dir);
}

/** Reads the label back from a visual finding's detail, which triage writes as `<label>: <reason>`. */
export function triageOf(detail: string | undefined): Triage | undefined {
  const m = /^([a-z]+): (.+)$/s.exec(detail ?? '');
  if (!m || !(TRIAGE_LABELS as readonly string[]).includes(m[1] as string)) return undefined;
  return { label: m[1] as TriageLabel, reason: (m[2] as string).trim() };
}

export const approveCommand = (step: string): string => `kaas-qa coverage visual approve ${step}`;

const ORDER: Record<ReviewStatus, number> = { changed: 0, new: 1, match: 2 };

/** Every step with an actual screenshot, changed first, then new, then matching, each by name. */
export function reviewSteps(cwd: string): VisualReviewStep[] {
  const root = visualRoot(cwd);
  const p = visualPaths(root);
  if (!existsSync(p.actual)) return [];
  // Run ids sort by time, so the last finding for a fingerprint is the latest compare.
  const latest = new Map<string, FindingV1>();
  for (const f of readFindings(cwd)) if (f.mode === 'visual') latest.set(f.fingerprint, f);
  const out = readdirSync(p.actual)
    .filter((f) => f.endsWith('.png'))
    .map((file): VisualReviewStep => {
      const step = file.slice(0, -4);
      const has = { baseline: existsSync(join(p.baseline, file)), actual: true, diff: existsSync(join(p.diff, file)) };
      const f = latest.get(visualFingerprint(step));
      const open = f !== undefined && (f.status ?? 'open') === 'open';
      const status: ReviewStatus = !has.baseline ? 'new' : open ? 'changed' : 'match';
      const triage = f && open ? triageOf(f.detail) : undefined;
      return {
        step,
        status,
        ...(triage ? { triage } : {}),
        ...(f
          ? { finding: { id: f.id, run_id: f.run_id, severity: f.severity, title: f.title, ...(f.detail ? { detail: f.detail } : {}), status: f.status ?? 'open' } }
          : {}),
        has,
        approve: approveCommand(step),
      };
    });
  return out.sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.step.localeCompare(b.step));
}

/** Counts by status and by triage label, for the page header. */
export function reviewCounts(steps: VisualReviewStep[]): Record<ReviewStatus | TriageLabel | 'untriaged', number> {
  const c = { changed: 0, new: 0, match: 0, intended: 0, bug: 0, noise: 0, untriaged: 0 };
  for (const s of steps) {
    c[s.status]++;
    if (s.status === 'changed') c[s.triage?.label ?? 'untriaged']++;
  }
  return c;
}

const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/visual',
  scope: 'run.read',
  handler({ store }) {
    try {
      const steps = reviewSteps(store.root);
      return { body: { steps, counts: reviewCounts(steps) } };
    } catch (e) {
      return { status: 500, body: { error: `Could not read the visual folder: ${e instanceof Error ? e.message : String(e)}` } };
    }
  },
};
export default route;
