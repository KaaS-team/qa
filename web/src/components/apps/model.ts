/**
 * What the Applications and Get started pages show, worked out from one GET /api/v1/apps. Pure, so
 * test/web-apps.test.ts checks it without a browser; apps-page.ts and onboarding-page.ts only draw the result.
 * The shapes mirror src/dashboard/api/routes/apps.ts.
 */
import type { ApiResult } from '../../lib/api.ts';

export const APPS_PATH = 'apps';

export interface EnvironmentView {
  id: string;
  name: string;
  url: string;
  default: boolean;
}
export interface AppView {
  id: string;
  name: string;
  url: string;
  environments: EnvironmentView[];
  default_environment: string | null;
}
export interface RepoView {
  remote: string;
  provider: 'github' | 'gitlab' | 'bitbucket' | 'other';
  slug: string | null;
  ci: boolean;
}
export type StepId = 'app' | 'environments' | 'repo';
export interface OnboardingStep {
  id: StepId;
  label: string;
  done: boolean;
  href: string;
}
export interface AppsBody {
  apps: AppView[];
  repo: RepoView | null;
  onboarding: { done: boolean; next: StepId | null; steps: OnboardingStep[] };
  error?: string;
}

export interface EnvRow {
  id: string;
  name: string;
  host: string;
  url: string;
  isDefault: boolean;
}
export interface AppCard {
  id: string;
  name: string;
  host: string;
  url: string;
  envs: EnvRow[];
  /** "2 environments", "No environments yet". */
  envSummary: string;
}
export interface RepoLine {
  label: string;
  tone: 'ok' | 'warn' | 'mute';
  status: string;
}

export type StepState = 'done' | 'next' | 'todo';
export interface StepView {
  id: StepId;
  label: string;
  href: string;
  state: StepState;
}
export interface Progress {
  done: number;
  total: number;
  /** "1 of 3 done", or "All set" when every step is done. */
  label: string;
}

export type AppsView =
  | { kind: 'error'; title: string; message: string }
  | { kind: 'empty'; steps: StepView[]; progress: Progress }
  | { kind: 'list'; apps: AppCard[]; repo: RepoLine; steps: StepView[]; progress: Progress; onboardingDone: boolean };

/** `https://staging.shop.test:8443/x` gives `staging.shop.test:8443`; anything unparsable comes back as given. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export function appCard(a: AppView): AppCard {
  // The default environment first, then the order the config lists them in.
  const envs = a.environments
    .map((e) => ({ id: e.id, name: e.name, host: hostOf(e.url), url: e.url, isDefault: e.id === a.default_environment }))
    .sort((x, y) => Number(y.isDefault) - Number(x.isDefault));
  return {
    id: a.id,
    name: a.name,
    host: hostOf(a.url),
    url: a.url,
    envs,
    envSummary: envs.length ? plural(envs.length, 'environment', 'environments') : 'No environments yet',
  };
}

export function repoLine(repo: RepoView | null): RepoLine {
  if (!repo) return { label: 'No repo found', tone: 'mute', status: 'Not connected' };
  const label = repo.slug ?? repo.remote;
  return repo.ci ? { label, tone: 'ok', status: 'Runs in CI' } : { label, tone: 'warn', status: 'Not in CI yet' };
}

/** Done steps are done; the first open step is next; the rest wait. */
export function stepsView(steps: OnboardingStep[]): { steps: StepView[]; progress: Progress } {
  let nextGiven = false;
  const out = steps.map((s): StepView => {
    let state: StepState = 'done';
    if (!s.done) {
      state = nextGiven ? 'todo' : 'next';
      nextGiven = true;
    }
    return { id: s.id, label: s.label, href: s.href, state };
  });
  const done = steps.filter((s) => s.done).length;
  const total = steps.length;
  return { steps: out, progress: { done, total, label: done === total ? 'All set' : `${done} of ${total} done` } };
}

function errorFor(status: number, message: string): { title: string; message: string } {
  if (status === 401) return { title: 'Sign in to see applications', message: 'Your session has ended. Sign in again, then reload this page.' };
  if (status === 403) return { title: 'No access to applications', message: 'Ask an admin of this project for viewer access.' };
  return { title: 'Applications did not load', message: `${message} Check that kaas-qa dashboard is running, then reload.` };
}

function isBody(v: unknown): v is AppsBody {
  const b = v as Partial<AppsBody> | null;
  return !!b && Array.isArray(b.apps) && !!b.onboarding && Array.isArray(b.onboarding.steps);
}

export function appsView(r: ApiResult<unknown>): AppsView {
  if (!r.ok) return { kind: 'error', ...errorFor(r.status, r.message) };
  if (!isBody(r.data)) return { kind: 'error', ...errorFor(200, 'The dashboard answered in a shape this page does not know.') };
  const body = r.data;
  const { steps, progress } = stepsView(body.onboarding.steps);
  // readSetup gives an empty setup when the file is unreadable, so an error only ever comes with no apps.
  if (body.apps.length === 0) {
    if (body.error) return { kind: 'error', title: 'The config file cannot be read', message: 'Fix kaas-qa.config.json in your repo, then reload.' };
    return { kind: 'empty', steps, progress };
  }
  return {
    kind: 'list',
    apps: body.apps.map(appCard),
    repo: repoLine(body.repo),
    steps,
    progress,
    onboardingDone: body.onboarding.done,
  };
}
