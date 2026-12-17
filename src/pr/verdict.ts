/** Builds verdict.v1 from a diff, the tests it reaches and the run results. */
import type { EvidenceV1, KnowledgeV1, Reason, RunV1, TestV1, VerdictV1 } from '../contracts/index.ts';
import type { ChecklistItem } from '../github/checklist.ts';
import { classifyDiff } from './diff.ts';
import { mapDiffToFlows } from './map.ts';
import { buildChecklist, computeOutcome, computeRisk } from './risk.ts';

export interface VerdictInput {
  pr: VerdictV1['pr'];
  runId: string;
  files: string[];
  tests: TestV1[];
  knowledge?: KnowledgeV1;
  /** Absent when nothing ran. */
  run?: RunV1;
  /** Evidence by test id. */
  evidence?: Record<string, EvidenceV1>;
  /** Where each test's evidence file lives, by test id. Falls back to the case's evidence_ref. */
  evidenceRefs?: Record<string, string>;
}

export interface VerdictResult {
  verdict: VerdictV1;
  /** Route paths for a short exploration of the changed surface. */
  exploreRoutes: string[];
  /** Test ids that should run for this diff. */
  testsToRun: string[];
  /** One line per affected test, for the live PR checklist comment. */
  checklist: ChecklistItem[];
}

const empty = { summary: '', repro_steps: [], failing_tests: [] };

function base(input: VerdictInput, verdict: VerdictV1['verdict'], flows: string[], reasons: Reason[]): VerdictV1 {
  return {
    schema: 'verdict.v1',
    run_id: input.runId,
    pr: input.pr,
    verdict,
    affected_flows: flows,
    reasons,
    evidence_refs: [],
    for_agent: { ...empty, summary: reasons.map((r) => r.message).join(' ') },
  };
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url.split('?')[0] ?? url;
  }
}

/** The first step with a console error or a failed request, else the last step recorded. */
export function findFailure(ev: EvidenceV1 | undefined): { step?: string; actual?: string } {
  if (!ev || ev.steps.length === 0) return {};
  for (const s of ev.steps) {
    const err = s.console.find((c) => c.level === 'error');
    if (err) return { step: s.text, actual: `Console error: ${err.text}` };
    const bad = s.network.find((n) => n.status === undefined || n.status >= 400);
    if (bad) return { step: s.text, actual: `${bad.method} ${pathOf(bad.url)} ${bad.status === undefined ? 'got no response' : `returned ${bad.status}`}` };
  }
  const last = ev.steps[ev.steps.length - 1]!;
  return { step: last.text, actual: 'The step did not complete as expected.' };
}

function buildRaw(input: VerdictInput): Omit<VerdictResult, 'checklist'> & { flowCount: number } {
  const kind = classifyDiff(input.files);
  const none = { exploreRoutes: [], testsToRun: [], flowCount: 0 };
  if (kind !== 'code') {
    const why =
      kind === 'empty'
        ? 'The diff has no changed files.'
        : kind === 'docs'
          ? 'Only documentation changed, so no flow is affected.'
          : 'Only tests or documentation changed, so no flow is affected.';
    return { verdict: base(input, 'skipped', [], [{ flow: '-', message: why }]), ...none };
  }

  const match = mapDiffToFlows(input.files, input.knowledge, input.tests);
  const common = { exploreRoutes: match.routes, testsToRun: match.tests, flowCount: match.flows.length };
  if (match.tests.length === 0) {
    const msg = 'No test covers the changed files, so this change is not verified.';
    const v = base(input, 'unverified', [], [{ flow: '-', message: msg }]);
    v.for_agent.suspected_files = input.files;
    return { verdict: v, ...common };
  }

  const byId = new Map(input.tests.map((t) => [t.id, t]));
  const cases = new Map((input.run?.cases ?? []).map((c) => [c.test_id, c]));
  const failed: string[] = [];
  const unverified: Reason[] = [];
  const reasons: Reason[] = [];
  const refs: string[] = [];

  for (const id of match.tests) {
    const t = byId.get(id)!;
    const c = cases.get(id);
    const ref = input.evidenceRefs?.[id] ?? c?.evidence_ref;
    if (c?.status === 'passed') continue;
    if (c?.status === 'failed') {
      failed.push(id);
      const f = findFailure(input.evidence?.[id]);
      reasons.push({
        flow: t.flow,
        test_id: id,
        message: f.step ? `Failed at step "${f.step}". ${f.actual ?? ''}`.trim() : 'The test failed.',
      });
      if (ref) refs.push(ref);
    } else {
      const why = !c
        ? 'The test did not run.'
        : c.status === 'error'
          ? 'The test could not finish because of a run error.'
          : 'The test did not finish.';
      unverified.push({ flow: t.flow, test_id: id, message: why });
    }
  }

  const flows = match.flows;
  if (failed.length > 0) {
    const v = base(input, 'fail', flows, [...reasons, ...unverified]);
    const first = byId.get(failed[0]!)!;
    const f = findFailure(input.evidence?.[first.id]);
    v.evidence_refs = refs;
    v.for_agent = {
      summary: `${first.title}: ${reasons[0]?.message ?? 'failed.'}`,
      repro_steps: first.steps.map((s) => s.text),
      failing_tests: failed,
      repro_command: `npx kaas-qa run --test ${first.id}`,
      suspected_files: match.filesByFlow[first.flow] ?? match.suspectedFiles,
      ...(f.step ? { failing_step: f.step } : {}),
      expected: first.expectations.join(' ') || first.steps[first.steps.length - 1]?.text || 'The flow completes.',
      actual: f.actual ?? 'The test failed.',
      ...(refs.length ? { evidence_links: refs } : {}),
    };
    return { verdict: v, ...common };
  }
  if (unverified.length > 0) {
    const v = base(input, 'unverified', flows, unverified);
    v.for_agent.suspected_files = match.suspectedFiles;
    return { verdict: v, ...common };
  }
  const v = base(input, 'pass', flows, [{ flow: flows.join(', '), message: `All ${match.tests.length} affected test(s) passed.` }]);
  v.evidence_refs = match.tests.map((id) => input.evidenceRefs?.[id] ?? cases.get(id)?.evidence_ref).filter((r): r is string => !!r);
  return { verdict: v, ...common };
}

/** The verdict plus its outcome, risk and checklist. */
export function buildVerdict(input: VerdictInput): VerdictResult {
  const { flowCount, ...r } = buildRaw(input);
  const byId = new Map(input.tests.map((t) => [t.id, t]));
  const checklist = buildChecklist(r.testsToRun, (id) => byId.get(id)?.flow ?? id, input.run);
  r.verdict.outcome = computeOutcome(r.verdict.verdict, checklist);
  r.verdict.risk = computeRisk(input.files, input.knowledge, flowCount);
  return { ...r, checklist };
}
