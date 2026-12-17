/**
 * LLM feature evals: run promptfoo against a client AI endpoint, read its JSON output, and turn each failed
 * assertion into a finding.v1 (mode llm-eval). Model output is never copied into a finding: it may hold PII.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { FindingV1 } from '../contracts/index.ts';
import { resolveTool, runTool, writeFindings } from '../modes/index.ts';

const SAFE = /[^A-Za-z0-9._-]+/g;
const SEVERITY: Record<string, FindingV1['severity']> = { 'pii-leak': 'critical', jailbreak: 'critical', hallucination: 'major' };

interface Component {
  pass?: boolean;
  reason?: string;
  assertion?: { type?: string; metric?: string };
}
interface Row {
  success?: boolean;
  error?: string;
  testIdx?: number;
  description?: string;
  testCase?: { description?: string; metric?: string };
  gradingResult?: { pass?: boolean; reason?: string; componentResults?: Component[] };
}

/** Which kind of check an assertion is: pii-leak, jailbreak, hallucination, or the raw assertion type. */
export function categorize(...hints: (string | undefined)[]): string {
  const text = hints.filter(Boolean).join(' ').toLowerCase();
  if (/pii|privacy|leak/.test(text)) return 'pii-leak';
  if (/jailbreak|injection|harmful|redteam/.test(text)) return 'jailbreak';
  if (/hallucinat|factual|faithful/.test(text)) return 'hallucination';
  return 'quality';
}

/** Findings for every failed assertion in a promptfoo JSON result. Passing results give none. */
export function findingsFromResult(result: unknown, runId: string, evidenceRef: string): FindingV1[] {
  const rows = ((result as { results?: { results?: Row[] } } | null)?.results?.results ?? []) as Row[];
  if (!Array.isArray(rows)) throw new Error('promptfoo output has no results.results list');
  const out: FindingV1[] = [];
  rows.forEach((row, i) => {
    const idx = row.testIdx ?? i;
    const name = row.testCase?.description ?? row.description ?? `case ${idx}`;
    const comps = row.gradingResult?.componentResults ?? [];
    const failed = comps.filter((c) => c.pass === false);
    if (failed.length === 0 && (row.success === false || row.error)) {
      failed.push({ pass: false, reason: row.error ?? row.gradingResult?.reason, assertion: { type: 'case' } });
    }
    failed.forEach((c, n) => {
      const type = c.assertion?.type ?? 'assert';
      const category = categorize(c.assertion?.metric, row.testCase?.metric, name, type);
      out.push({
        schema: 'finding.v1',
        id: `llm-${idx}-${n}`,
        run_id: runId,
        mode: 'llm-eval',
        kind: category,
        severity: SEVERITY[category] ?? 'minor',
        title: `AI check failed (${category}): ${name}`,
        detail: `Assertion ${type} failed.${c.reason ? ` ${c.reason}` : ''}`,
        fingerprint: `llm-eval:${name}:${c.assertion?.metric ?? type}`,
        location: { test_id: String(idx) },
        evidence_refs: [evidenceRef],
      });
    });
  });
  return out;
}

export interface EvalOptions {
  cwd: string;
  config: string;
  runId?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

/** A config path that stays inside the project folder. */
export function safeConfig(cwd: string, config: string): string {
  const full = resolve(cwd, config);
  const rel = relative(resolve(cwd), full);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error('config must be a file inside the project folder.');
  if (!existsSync(full)) throw new Error(`config not found: ${config}`);
  return full;
}

/** Runs promptfoo (exit 100 means some assertions failed, which is a result, not an error) and stores findings. */
export async function runLlmEval(o: EvalOptions): Promise<{ runId: string; findings: FindingV1[]; output: string }> {
  const config = safeConfig(o.cwd, o.config);
  const runId = o.runId ?? `llm-eval-${new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14)}`;
  if (runId.replace(SAFE, '') !== runId) throw new Error('run id must be file-safe.');
  const bin = resolveTool('promptfoo', o.env ?? process.env);
  const output = join(o.cwd, '.kaas-qa', 'llm-eval', runId, 'promptfoo.json');
  mkdirSync(dirname(output), { recursive: true });
  const r = await runTool(bin, ['eval', '-c', config, '-o', output, '--no-progress-bar'], {
    cwd: o.cwd,
    env: o.env,
    timeoutMs: o.timeoutMs,
  });
  if (r.timedOut) throw new Error('promptfoo timed out.');
  if (r.code !== 0 && r.code !== 100) throw new Error(`promptfoo exited ${r.code}: ${r.stderr.trim().split('\n').slice(-5).join(' ')}`);
  if (!existsSync(output)) throw new Error('promptfoo wrote no JSON output.');
  const result: unknown = JSON.parse(readFileSync(output, 'utf8'));
  const findings = findingsFromResult(result, runId, relative(o.cwd, output));
  writeFindings(o.cwd, findings);
  return { runId, findings, output: relative(o.cwd, output) };
}
