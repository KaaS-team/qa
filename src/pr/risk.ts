/** Outcome (the check headline) and risk (the qa:risk label) for a verdict. */
import type { KnowledgeV1, RunV1, VerdictV1 } from '../contracts/index.ts';
import type { ChecklistItem } from '../github/checklist.ts';
import { classifyDiff } from './diff.ts';

type Outcome = NonNullable<VerdictV1['outcome']>;
type Risk = NonNullable<VerdictV1['risk']>;

/** Paths where a bug costs money, access or data. */
const SENSITIVE = /(^|[/._-])(auth|login|logout|session|password|payment|pay|checkout|billing|invoice|secret|token|permission|security|migration|migrations|schema)([/._-]|$)|\.env/i;

export function computeRisk(files: string[], knowledge: KnowledgeV1 | undefined, flowCount: number): Risk {
  const kind = classifyDiff(files);
  if (kind !== 'code') return 'low';
  if (files.some((f) => SENSITIVE.test(f)) || files.length >= 20) return 'high';
  if (!knowledge && flowCount === 0) return 'unknown';
  if (flowCount >= 3 || files.length >= 8) return 'medium';
  return 'low';
}

/** Every reached flow passed, some went untested, a bug was found, or nothing could be tested. */
export function computeOutcome(verdict: VerdictV1['verdict'], items: ChecklistItem[]): Outcome {
  if (verdict === 'fail') return 'bugs-found';
  if (verdict === 'pass') return 'fully-verified';
  if (verdict === 'unverified' && items.some((i) => i.status === 'passed')) return 'partially-verified';
  return 'cant-verify';
}

/** One checklist line per test the diff reaches. A test with no case yet is pending. */
export function buildChecklist(testIds: string[], flowOf: (id: string) => string, run: RunV1 | undefined): ChecklistItem[] {
  const cases = new Map((run?.cases ?? []).map((c) => [c.test_id, c.status]));
  return testIds.map((id) => {
    const s = cases.get(id);
    const status: ChecklistItem['status'] = s === 'passed' ? 'passed' : s === 'failed' || s === 'error' ? 'failed' : s === 'skipped' ? 'skipped' : 'pending';
    return { flow: flowOf(id), test_id: id, status };
  });
}
