/** The `ci` job: read the GitHub env, pick pull request or schedule, run that plan. Owned by A13. */
import { existsSync, readFileSync } from 'node:fs';
import { runPr, type PrOptions } from '../pr/index.ts';
import { runnerFire, tick, type Fired } from '../schedule/index.ts';

export type CiPlan =
  | { kind: 'pr'; repo: string; number: number; base: string; head: string }
  | { kind: 'schedule' }
  | { kind: 'none'; reason: string };

type Env = Record<string, string | undefined>;

/** Decides what to run from GITHUB_* variables and the event payload file. */
export function detectPlan(env: Env, readEvent: (path: string) => unknown = readEventFile): CiPlan {
  const name = env['GITHUB_EVENT_NAME'];
  if (name === 'schedule' || name === 'workflow_dispatch') return { kind: 'schedule' };
  if (name === 'pull_request' || name === 'pull_request_target') {
    const repo = env['GITHUB_REPOSITORY'];
    const path = env['GITHUB_EVENT_PATH'];
    const ev = path ? (readEvent(path) as { pull_request?: { number?: number; base?: { sha?: string }; head?: { sha?: string } } } | undefined) : undefined;
    const pr = ev?.pull_request;
    const number = pr?.number ?? Number(/^refs\/pull\/(\d+)\//.exec(env['GITHUB_REF'] ?? '')?.[1]);
    const base = pr?.base?.sha ?? (env['GITHUB_BASE_REF'] ? `origin/${env['GITHUB_BASE_REF']}` : undefined);
    const head = pr?.head?.sha ?? env['GITHUB_SHA'];
    if (!repo || !Number.isInteger(number) || number < 1 || !base || !head) return { kind: 'none', reason: 'a pull request event needs GITHUB_REPOSITORY, a PR number, a base and a head' };
    return { kind: 'pr', repo, number, base, head };
  }
  return { kind: 'none', reason: `event ${name ?? '(none)'} is not a pull request or a schedule` };
}

function readEventFile(path: string): unknown {
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

export interface CiDeps {
  runPr: (o: PrOptions) => Promise<{ verdict: { verdict: string; reasons: { message: string }[] } }>;
  tick: (root: string, now: Date) => Promise<Fired[]>;
}

export const realDeps: CiDeps = {
  runPr,
  tick: (root, now) => tick({ root, now, fire: runnerFire(root) }),
};

export interface CiOptions {
  cwd: string;
  env: Env;
  /** Preview URL a pull request runs against. */
  url?: string;
  /** Post the verdict as a GitHub check. Defaults on when a token is set. */
  post?: boolean;
  now?: Date;
}

export interface CiResult {
  plan: CiPlan;
  ok: boolean;
  lines: string[];
}

export async function runCi(o: CiOptions, deps: CiDeps = realDeps): Promise<CiResult> {
  const plan = detectPlan(o.env);
  if (plan.kind === 'none') return { plan, ok: true, lines: [`Nothing to do: ${plan.reason}.`] };
  if (plan.kind === 'schedule') {
    const fired = await deps.tick(o.cwd, o.now ?? new Date());
    const lines = fired.length ? fired.map((f) => (f.error ? `${f.schedule}: ${f.error}` : `${f.ok ? 'passed' : 'failed'} ${f.schedule} ${f.run}`)) : ['No schedule was due.'];
    return { plan, ok: fired.every((f) => f.ok), lines };
  }
  if (!o.url) throw new Error('A pull request run needs --url, the preview URL.');
  const token = o.env['GITHUB_TOKEN'];
  const post = (o.post ?? !!token) ? 'github' : 'none';
  const r = await deps.runPr({ cwd: o.cwd, base: plan.base, head: plan.head, url: o.url, repo: plan.repo, number: plan.number, post, ...(token ? { token } : {}) });
  return { plan, ok: r.verdict.verdict !== 'fail', lines: [`${r.verdict.verdict}: ${r.verdict.reasons.map((x) => x.message).join(' ')}`] };
}
