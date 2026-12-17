/** Runs the unmodified k6 binary on a generated script and turns broken thresholds into findings (mode: load). */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { FindingV1 } from '../contracts/index.ts';
import { ToolMissing, resolveTool, runTool, writeFindings } from '../modes/index.ts';
import type { Resolver } from '../net/index.ts';
import { assertAllowedResolved, loadLoadConfig } from './config.ts';
import { buildScript, targetsFromFlow, targetsFromSpec } from './script.ts';

export const USAGE = [
  'usage: kaas-qa load (--spec <openapi.json> | --flow <test.qa.md>) [options]',
  '  --base-url <url>      target; must be the configured load.baseUrl or an allowlisted host',
  '  --duration <seconds>  total run time (default from config, 60)',
  '  --vus <n>             peak virtual users',
  '  --p95 <ms>            p95 latency threshold',
  '  --error-rate <0..1>   largest share of failed requests',
  '  --run <id>            run id for the findings (default load-<time>)',
  'Settings live under "load" in kaas-qa.config.json: baseUrl, allowHosts, p95Ms, errorRate, vus, durationSeconds.',
  'Needs the k6 binary on PATH, or KAAS_QA_K6_BIN. Only GET requests are sent.',
];

export interface LoadOutcome {
  code: number;
  lines: string[];
  data?: unknown;
}

interface Threshold {
  metric: string;
  expr: string;
  ok: boolean;
}

/** Thresholds from a k6 --summary-export file. Newer k6 writes {ok}, older writes a boolean that means ok. */
export function readThresholds(summary: unknown): Threshold[] {
  const metrics = ((summary as { metrics?: Record<string, { thresholds?: Record<string, unknown> }> })?.metrics ?? {}) as Record<string, { thresholds?: Record<string, unknown> }>;
  const out: Threshold[] = [];
  for (const [metric, m] of Object.entries(metrics)) {
    for (const [expr, v] of Object.entries(m?.thresholds ?? {})) {
      const ok = typeof v === 'boolean' ? v : (v as { ok?: boolean } | null)?.ok === true;
      out.push({ metric, expr, ok });
    }
  }
  return out;
}

function metricValues(summary: unknown, metric: string): Record<string, number> {
  const m = (summary as { metrics?: Record<string, Record<string, unknown>> })?.metrics?.[metric] ?? {};
  const v = (m['values'] ?? m) as Record<string, unknown>;
  const out: Record<string, number> = {};
  for (const [k, x] of Object.entries(v)) if (typeof x === 'number') out[k] = x;
  return out;
}

export function thresholdFindings(runId: string, summary: unknown, evidence: string): FindingV1[] {
  return readThresholds(summary)
    .filter((t) => !t.ok)
    .map((t, i) => {
      const vals = metricValues(summary, t.metric);
      const observed = Object.entries(vals).map(([k, x]) => `${k}=${Number(x.toFixed(4))}`).join(', ');
      const errors = t.metric === 'http_req_failed';
      return {
        schema: 'finding.v1',
        id: `load-${i + 1}`,
        run_id: runId,
        mode: 'load',
        kind: 'threshold',
        severity: errors ? 'critical' : 'major',
        title: errors ? `Error rate broke the limit ${t.expr} under load` : `${t.metric} broke the limit ${t.expr} under load`,
        detail: `Threshold ${t.expr} on ${t.metric} failed. Observed: ${observed || 'no values in the summary'}.`,
        fingerprint: `load:${t.metric}:${t.expr}`,
        evidence_refs: [evidence],
      };
    });
}

export async function runLoad(args: string[], cwd: string, opts: { resolver?: Resolver } = {}): Promise<LoadOutcome> {
  try {
    const { values } = parseArgs({
      args,
      options: {
        spec: { type: 'string' },
        flow: { type: 'string' },
        'base-url': { type: 'string' },
        duration: { type: 'string' },
        vus: { type: 'string' },
        p95: { type: 'string' },
        'error-rate': { type: 'string' },
        run: { type: 'string' },
      },
    });
    if (!!values.spec === !!values.flow) return { code: 1, lines: USAGE };
    const cfg = loadLoadConfig(cwd);
    const base = values['base-url'] ?? cfg.baseUrl;
    if (!base) return { code: 1, lines: ['kaas-qa load: no target. Pass --base-url or set load.baseUrl in kaas-qa.config.json.'] };
    // Refuse before anything is written or run.
    await assertAllowedResolved(base, cfg, opts.resolver);
    const pos = (v: string | undefined, d: number, name: string, max = Infinity) => {
      if (v === undefined) return d;
      const n = Number(v);
      if (!(n > 0 && n <= max)) throw new Error(`--${name} must be a number above 0${max < Infinity ? ` and at most ${max}` : ''}.`);
      return n;
    };
    let targets;
    if (values.spec) {
      targets = targetsFromSpec(JSON.parse(readFileSync(resolve(cwd, values.spec), 'utf8')));
      if (targets.length === 0) return { code: 1, lines: ['kaas-qa load: the spec has no GET operations to load.'] };
    } else {
      targets = targetsFromFlow(readFileSync(resolve(cwd, values.flow!), 'utf8'));
    }
    const runId = values.run ?? `load-${new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14)}`;
    const script = buildScript({
      baseUrl: base,
      targets,
      vus: Math.round(pos(values.vus, cfg.vus, 'vus')),
      durationSeconds: Math.round(pos(values.duration, cfg.durationSeconds, 'duration')),
      p95Ms: pos(values.p95, cfg.p95Ms, 'p95'),
      errorRate: pos(values['error-rate'], cfg.errorRate, 'error-rate', 1),
    });
    const dir = join(cwd, '.kaas-qa', 'load', runId);
    mkdirSync(dir, { recursive: true });
    const scriptPath = join(dir, 'script.js');
    const summaryPath = join(dir, 'summary.json');
    writeFileSync(scriptPath, script);
    const k6 = resolveTool('k6');
    const r = await runTool(k6, ['run', `--summary-export=${summaryPath}`, scriptPath], { cwd });
    if (r.timedOut) return { code: 1, lines: ['kaas-qa load: k6 timed out.'] };
    let summary: unknown;
    try {
      summary = JSON.parse(readFileSync(summaryPath, 'utf8'));
    } catch {
      return { code: 1, lines: [`kaas-qa load: k6 exited ${r.code} without a summary.`, ...r.stderr.trim().split('\n').slice(-5)] };
    }
    // k6 exits 99 when a threshold fails; anything else non-zero is a broken run, not a finding.
    if (r.code !== 0 && r.code !== 99) return { code: 1, lines: [`kaas-qa load: k6 exited ${r.code}.`, ...r.stderr.trim().split('\n').slice(-5)] };
    const findings = thresholdFindings(runId, summary, `.kaas-qa/load/${runId}/summary.json`);
    writeFindings(cwd, findings);
    const checked = readThresholds(summary);
    const lines = checked.map((t) => `${t.ok ? 'pass' : 'FAIL'} ${t.metric} ${t.expr}`);
    if (checked.length === 0) lines.push('k6 reported no thresholds.');
    lines.push(`${findings.length} finding(s) for run ${runId}.`);
    return { code: findings.length ? 1 : 0, lines, data: { run_id: runId, findings, summary: `.kaas-qa/load/${runId}/summary.json` } };
  } catch (e) {
    if (e instanceof ToolMissing) return { code: 1, lines: [e.message] };
    return { code: 1, lines: [`kaas-qa load: ${e instanceof Error ? e.message : String(e)}`] };
  }
}
