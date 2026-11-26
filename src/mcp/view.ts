/** What MCP clients see of a run. Plain words only: no hostnames of ours, no stack traces, no model detail. */
import type { RunV1 } from '../contracts/index.ts';
import { isActive } from './jobs.ts';
import { readEvidence, readRunMessages } from './workspace.ts';

export type RunStatus = 'running' | 'finished' | 'cancelled';

export function runStatus(run: RunV1): RunStatus {
  if (isActive(run.id) || !run.ended_at) return 'running';
  return run.cases.some((c) => c.status === 'skipped') ? 'cancelled' : 'finished';
}

export function summarizeRun(run: RunV1) {
  const n = (s: string) => run.cases.filter((c) => c.status === s).length;
  return {
    id: run.id,
    status: runStatus(run),
    trigger: run.trigger,
    target_url: run.target_url,
    started_at: run.started_at,
    ended_at: run.ended_at ?? null,
    total: run.cases.length,
    passed: n('passed'),
    failed: n('failed') + n('error'),
  };
}

export function detailRun(run: RunV1) {
  const messages = readRunMessages(run.id);
  return {
    ...summarizeRun(run),
    cases: run.cases.map((c) => ({
      test_id: c.test_id,
      status: c.status,
      duration_ms: c.duration_ms ?? null,
      what_broke: c.status === 'failed' || c.status === 'error' ? (messages[c.test_id] ?? 'No detail was recorded.') : null,
      has_evidence: readEvidence(run.id, c.test_id) !== undefined,
    })),
  };
}
