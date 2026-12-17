/** Shared entry for `kaas-qa coverage` and the MCP `coverage` tool: same arguments, same results. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { apiFindings, generateApiCases, runApiCases } from './api.ts';
import { loadCoverageConfig } from './config.ts';
import { expandMatrix } from './matrix.ts';
import type { ModelClient } from '../runner/model.ts';
import { writeFindings } from '../modes/findings.ts';
import { approveVisual, compareVisual, visualFindingsV1, visualRunId } from './triage.ts';

export interface CoverageOutcome {
  code: number;
  lines: string[];
  data?: unknown;
}

export interface CoverageDeps {
  /** The triage model. Defaults to the one kaas-qa.config.json names, loaded only when a diff needs a label. */
  model?: () => ModelClient | Promise<ModelClient>;
  env?: NodeJS.ProcessEnv;
  now?: Date;
}

async function configuredModel(cwd: string): Promise<ModelClient> {
  const { modelFromConfig } = await import('../runner/run.ts');
  return modelFromConfig(cwd);
}

export const USAGE = [
  'usage: kaas-qa coverage <mode> [options]',
  '  visual compare [--no-triage]  diff actual screenshots against baselines (odiff, or the built-in diff)',
  '                              and label each diff intended, bug or noise with the model',
  '  visual approve [step...]    promote actual screenshots to baselines and resolve their findings',
  '  api <openapi.json> --base-url <url>   run generated API tests',
  '  matrix                      list the persona and locale cells from config',
];

export async function runCoverage(args: string[], cwd: string, deps: CoverageDeps = {}): Promise<CoverageOutcome> {
  const [mode, sub, ...rest] = args;
  try {
    const cfg = loadCoverageConfig(cwd);
    if (mode === 'visual' && sub === 'compare') {
      const unknown = rest.filter((a) => a !== '--no-triage');
      if (unknown.length) return { code: 1, lines: [`unknown option: ${unknown.join(' ')}`, ...USAGE] };
      const root = resolve(cwd, cfg.visual.dir);
      const visual = { ...cfg.visual, triage: cfg.visual.triage && !rest.includes('--no-triage') };
      const results = await compareVisual(root, visual, { model: deps.model ?? (() => configuredModel(cwd)), env: deps.env });
      const runId = visualRunId(deps.now);
      const findings = visualFindingsV1(runId, root, cwd, results);
      writeFindings(cwd, findings);
      const lines = results.map((r) => {
        if (r.status !== 'changed') return `${r.status.padEnd(7)} ${r.step}`;
        const size = r.sizeMismatch ? 'size changed' : `${(r.ratio * 100).toFixed(2)}% differ`;
        const label = r.triage ? `: ${r.triage.label}, ${r.triage.reason}` : r.triageError ? `: not triaged, ${r.triageError}` : '';
        return `changed ${r.step} (${size})${label}`;
      });
      if (results.length === 0) lines.push('no screenshots in the actual folder');
      const engine = results.find((r) => r.engine)?.engine;
      if (engine === 'pixel') lines.push('odiff is not installed; used the built-in pixel diff');
      return { code: findings.length ? 1 : 0, lines, data: { runId, results, findings } };
    }
    if (mode === 'visual' && sub === 'approve') {
      const done = approveVisual(cwd, resolve(cwd, cfg.visual.dir), rest);
      return { code: 0, lines: done.approved.length ? done.approved.map((s) => `approved ${s}`) : ['nothing to approve'], data: done };
    }
    if (mode === 'api') {
      const { values, positionals } = parseArgs({ args: args.slice(1), options: { 'base-url': { type: 'string' } }, allowPositionals: true });
      const file = positionals[0];
      const baseUrl = values['base-url'];
      if (!file || !baseUrl) return { code: 1, lines: ['usage: kaas-qa coverage api <openapi.json> --base-url <url>'] };
      const cases = generateApiCases(JSON.parse(readFileSync(resolve(cwd, file), 'utf8')));
      const results = await runApiCases(cases, baseUrl);
      const findings = apiFindings(results);
      const lines = results.map((r) => `${r.ok ? 'pass' : 'FAIL'} ${r.id}${r.ok ? '' : `: ${r.problems.join('; ')}`}`);
      return { code: findings.length ? 1 : 0, lines, data: { results, findings } };
    }
    if (mode === 'matrix') {
      const cells = expandMatrix(cfg.matrix);
      return { code: 0, lines: cells.map((c) => c.id), data: { cells } };
    }
    return { code: 1, lines: USAGE };
  } catch (e) {
    return { code: 1, lines: [`kaas-qa coverage: ${e instanceof Error ? e.message : String(e)}`] };
  }
}
