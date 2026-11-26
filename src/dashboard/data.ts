/**
 * What the dashboard reads. Runs, evidence, issues and knowledge come through the MCP workspace store,
 * so the dashboard and the agents see the same records. Tests come from the runner's finder, coverage
 * gaps from src/coverage/risk.ts, and verdicts are verdict.v1 files.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, normalize, relative, sep } from 'node:path';
import { validate, type EvidenceV1, type RunV1, type TestV1, type VerdictV1 } from '../contracts/index.ts';
import { parseGitLog, rankRisk, type RiskItem } from '../coverage/risk.ts';
import { isQuarantined, loadLedger, newLedger, type Ledger } from '../heal/flaky.ts';
import type { Issue } from '../mcp/jobs.ts';
import { summarizeRun } from '../mcp/view.ts';
import { getRun, listRuns, readCollection, readEvidence, readKnowledge, readRunMessages, setWorkspace } from '../mcp/workspace.ts';
import { findTests, STATE_DIR } from '../runner/run.ts';

export interface Store {
  root: string;
  runs(): RunV1[];
  run(id: string): RunV1 | undefined;
  messages(runId: string): Record<string, string>;
  evidence(runId: string, testId: string): { bundle: EvidenceV1; base: string } | undefined;
  issues(): Issue[];
  tests(): TestV1[];
  verdicts(): VerdictV1[];
  risk(): RiskItem[];
  schedules(): Schedule[];
  /** The flaky ledger from src/heal: true when the test is quarantined. */
  quarantined(testId: string): boolean;
}

/** A schedule runs tests on a cron; a monitor is a schedule that alerts on the first failure. */
export interface Schedule {
  id: string;
  name: string;
  kind: 'schedule' | 'monitor';
  cron: string;
  target_url: string;
  tests: string[];
  enabled: boolean;
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

/** True when `p` sits inside `root` after normalising. */
export function inside(root: string, p: string): boolean {
  const rel = relative(root, normalize(p));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) && !rel.split(sep).includes('..');
}

export function createStore(root: string): Store {
  // The MCP store keeps one workspace root per process. Point it here before every read, so two
  // dashboards in one process (tests, the screenshot script) never read each other's data.
  const ws = <T>(fn: () => T): T => {
    setWorkspace(root);
    return fn();
  };
  const state = (...p: string[]) => join(root, STATE_DIR, ...p);
  const loadFlaky = (): Ledger => {
    try {
      return loadLedger(state('flaky.json'));
    } catch {
      return newLedger();
    }
  };
  return {
    root,
    runs: () => ws(listRuns),
    run: (id) => ws(() => getRun(id)),
    messages: (id) => ws(() => readRunMessages(id)),
    evidence(runId, testId) {
      const bundle = ws(() => readEvidence(runId, testId));
      if (!bundle) return undefined;
      // Paths in a bundle are relative to the bundle file. Find which file readEvidence used.
      const direct = state('evidence', runId, `${testId}.json`);
      const ref = ws(() => getRun(runId))?.cases.find((c) => c.test_id === testId)?.evidence_ref;
      const file = existsSync(direct) || !ref ? direct : join(root, ref);
      return { bundle, base: dirname(file) };
    },
    issues: () => ws(() => readCollection<Issue>('issues')),
    tests() {
      const dir = join(root, 'qa');
      if (!existsSync(dir)) return [];
      try {
        return findTests(['qa'], root);
      } catch {
        return [];
      }
    },
    verdicts() {
      const files: string[] = [];
      const dir = state('verdicts');
      if (existsSync(dir)) files.push(...readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => join(dir, f)));
      const latest = join(root, '.kaas', 'verdict.json');
      if (existsSync(latest)) files.push(latest);
      const seen = new Set<string>();
      const out: VerdictV1[] = [];
      for (const f of files) {
        const v = readJson(f);
        if (!v || validate('verdict.v1', v).length) continue;
        const verdict = v as VerdictV1;
        const key = `${verdict.pr.repo}#${verdict.pr.number}@${verdict.pr.head_sha}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(verdict);
      }
      return out.sort((a, b) => b.pr.number - a.pr.number);
    },
    risk() {
      const knowledge = ws(readKnowledge);
      if (!knowledge) return [];
      let commits: string[][] = [];
      try {
        // The same log readGitLog asks for, with stderr kept off the terminal when root is not a repo.
        const out = execFileSync('git', ['log', '--since=90.days', '--name-only', '--pretty=format:@@%H'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
        commits = parseGitLog(out);
      } catch {
        commits = [];
      }
      return rankRisk(knowledge, this.tests(), commits);
    },
    quarantined: (testId) => isQuarantined(loadFlaky(), testId),
    schedules() {
      const v = readJson(state('schedules.json'));
      if (!Array.isArray(v)) return [];
      return v.filter((s): s is Schedule => !!s && typeof s.id === 'string' && typeof s.cron === 'string');
    },
  };
}

export { summarizeRun };

/** Run outcome in one word, for chips. */
export function runOutcome(run: RunV1): { label: string; status: 'pass' | 'fail' | 'wait' | 'info' } {
  const s = summarizeRun(run);
  if (s.status === 'running') return { label: 'Running', status: 'wait' };
  if (s.status === 'cancelled') return { label: 'Cancelled', status: 'info' };
  if (s.failed > 0) return { label: 'Failed', status: 'fail' };
  return { label: 'Passed', status: 'pass' };
}

export interface CaseSummary {
  test_id: string;
  title: string;
  flow: string;
  runs: number;
  passed: number;
  last_status: string;
  last_run: string;
  last_at: string;
  flaky: boolean;
}

/** One row per test: tests on disk plus any test id seen in a run. Runs are newest first. */
export function summarizeCases(tests: TestV1[], runs: RunV1[], quarantined: (testId: string) => boolean = () => false): CaseSummary[] {
  const byId = new Map<string, CaseSummary>();
  for (const t of tests) {
    byId.set(t.id, { test_id: t.id, title: t.title, flow: t.flow, runs: 0, passed: 0, last_status: 'never run', last_run: '', last_at: '', flaky: false });
  }
  for (const run of runs) {
    for (const c of run.cases) {
      if (c.status === 'queued' || c.status === 'running' || c.status === 'skipped') continue;
      let row = byId.get(c.test_id);
      if (!row) {
        row = { test_id: c.test_id, title: c.test_id, flow: '', runs: 0, passed: 0, last_status: 'never run', last_run: '', last_at: '', flaky: false };
        byId.set(c.test_id, row);
      }
      row.runs++;
      if (c.status === 'passed') row.passed++;
      if (!row.last_run) {
        row.last_status = c.status;
        row.last_run = run.id;
        row.last_at = run.started_at;
      }
    }
  }
  for (const row of byId.values()) row.flaky = quarantined(row.test_id);
  return [...byId.values()].sort((a, b) => a.test_id.localeCompare(b.test_id));
}

/** Share of changes that got a real verdict: pass or fail, not unverified or skipped. */
export function changesTested(verdicts: VerdictV1[]): { tested: number; total: number; percent: number | null } {
  const total = verdicts.length;
  const tested = verdicts.filter((v) => v.verdict === 'pass' || v.verdict === 'fail').length;
  return { tested, total, percent: total ? Math.round((tested / total) * 100) : null };
}
