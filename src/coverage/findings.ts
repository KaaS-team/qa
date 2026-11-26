/** One shape for what coverage modes find, and how it lands in a verdict.v1. */
import type { VerdictV1 } from '../contracts/index.ts';

export type FindingKind = 'visual' | 'api' | 'a11y' | 'performance' | 'console';

export interface Finding {
  kind: FindingKind;
  /** The flow or page the finding belongs to. */
  flow: string;
  message: string;
  testId?: string;
  /** Blocking findings turn a pass into a fail. */
  blocking: boolean;
  evidenceRef?: string;
}

/** Adds findings to a verdict as reasons. A blocking finding fails a passing verdict. */
export function mergeFindings(verdict: VerdictV1, findings: Finding[]): VerdictV1 {
  if (findings.length === 0) return verdict;
  const blocking = findings.filter((f) => f.blocking);
  const out: VerdictV1 = {
    ...verdict,
    reasons: [
      ...verdict.reasons,
      ...findings.map((f) => ({ flow: f.flow, ...(f.testId ? { test_id: f.testId } : {}), message: `[${f.kind}] ${f.message}` })),
    ],
    evidence_refs: [...new Set([...verdict.evidence_refs, ...findings.flatMap((f) => (f.evidenceRef ? [f.evidenceRef] : []))])],
    affected_flows: [...new Set([...verdict.affected_flows, ...findings.map((f) => f.flow)])],
  };
  if (blocking.length > 0) {
    if (verdict.verdict === 'pass') out.verdict = 'fail';
    out.for_agent = {
      ...verdict.for_agent,
      summary: [verdict.for_agent.summary, `${blocking.length} coverage finding${blocking.length === 1 ? '' : 's'} block this change.`].filter(Boolean).join(' '),
      failing_tests: [...new Set([...verdict.for_agent.failing_tests, ...blocking.flatMap((f) => (f.testId ? [f.testId] : []))])],
    };
  }
  return out;
}
