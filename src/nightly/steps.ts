/** The real steps of the nightly plan, built from the `nightly` block of kaas-qa.config.json. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FindingV1 } from '../contracts/index.ts';
import { writeFindings } from '../modes/index.ts';
import { CONFIG_FILE } from '../runner/run.ts';
import type { Step } from './index.ts';

export interface ModeStep {
  /** Step name, for example visual or a11y. */
  name: string;
  /** The kaas-qa command and arguments that run the mode. */
  command: string[];
  timeout_s?: number;
}

export interface NightlyConfig {
  /** App under test. */
  url?: string;
  /** Step names to skip. */
  skip?: string[];
  /** Seconds per step unless a step names its own. */
  timeout_s?: number;
  /** Page budget for the re-crawl. */
  crawl_budget?: number;
  modes?: ModeStep[];
}

export function loadNightlyConfig(cwd: string): NightlyConfig {
  const p = join(cwd, CONFIG_FILE);
  if (!existsSync(p)) return {};
  try {
    const v = (JSON.parse(readFileSync(p, 'utf8')) as { nightly?: NightlyConfig }).nightly;
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

const secs = (n: number | undefined) => (typeof n === 'number' && n > 0 ? n * 1000 : undefined);

/** Regression, re-crawl, then each configured mode. `only` keeps just the named steps. */
export function defaultSteps(cwd: string, cfg: NightlyConfig, skip: string[] = [], only?: string[]): Step[] {
  const skipped = new Set([...(cfg.skip ?? []), ...skip]);
  const url = cfg.url;
  const steps: Step[] = [
    {
      name: 'regression',
      timeoutMs: secs(cfg.timeout_s),
      async run() {
        if (!url) throw new Error('nightly.url is not set in kaas-qa.config.json');
        const { findTests, modelFromConfig, runTests } = await import('../runner/run.ts');
        const { launchDriver } = await import('../runner/playwright-driver.ts');
        const { run } = await runTests(findTests(['qa'], cwd), { cwd, baseUrl: url, model: modelFromConfig(cwd), launch: launchDriver });
        const bad = run.cases.filter((c) => c.status === 'failed' || c.status === 'error');
        const findings: FindingV1[] = bad.map((c) => ({
          schema: 'finding.v1',
          id: `${run.id}-${c.test_id}`.replace(/[^A-Za-z0-9._-]/g, '-'),
          run_id: run.id,
          mode: 'web',
          kind: 'test-failed',
          severity: 'major',
          title: `Test ${c.test_id} failed in the nightly run`,
          fingerprint: `web:test-failed:${c.test_id}`,
          location: { test_id: c.test_id },
          evidence_refs: c.evidence_ref ? [c.evidence_ref] : [],
        }));
        writeFindings(cwd, findings);
        return `${run.cases.length} tests, ${bad.length} failed`;
      },
    },
    {
      name: 'recrawl',
      timeoutMs: secs(cfg.timeout_s),
      async run() {
        if (!url) throw new Error('nightly.url is not set in kaas-qa.config.json');
        const { explore } = await import('../explore/index.ts');
        const r = await explore({ url, budget: cfg.crawl_budget ?? 25, cwd });
        return `${r.knowledge.routes.length} routes`;
      },
    },
    ...(cfg.modes ?? []).map(
      (m): Step => ({
        name: m.name,
        timeoutMs: secs(m.timeout_s ?? cfg.timeout_s),
        async run({ signal }) {
          const { loadCommands } = await import('../cli/registry.ts');
          const cmd = (await loadCommands()).find((c) => c.name === m.command[0]);
          if (!cmd) throw new Error(`no kaas-qa command named ${m.command[0]}`);
          const lines: string[] = [];
          const code = await cmd.run({ argv: m.command.slice(1), cwd, out: (l) => lines.push(l), err: (l) => lines.push(l) });
          if (signal.aborted) throw new Error('timed out');
          // Exit 1 from a mode means it found problems, which are findings, not a failed step.
          if (code > 1) throw new Error(`${m.command[0]} exited ${code}: ${lines.slice(-2).join(' ')}`);
          return `exit ${code}`;
        },
      }),
    ),
  ];
  return steps
    .filter((s) => !only || only.includes(s.name))
    .map((s) => (skipped.has(s.name) ? { ...s, skip: true, skipReason: 'skipped by config or flag' } : s));
}
