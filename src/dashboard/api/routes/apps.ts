/**
 * GET /api/v1/apps: the applications under test, their environments, the connected repo, and the first-run
 * onboarding steps the web app walks through (add app, add environment, connect repo). Read only. The app and its
 * environments come from kaas-qa.config.json through readSetup; logins and the inbox stay out, so no secret ref
 * leaves through here. The repo is read from .git/config with any credentials in the remote URL dropped.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { readSetup, slug, type ProjectSetup } from '../../pages/setup-config.ts';
import type { ApiRoute } from '../types.ts';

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
  /** The id of the default environment: the one marked default, else the first, else null. */
  default_environment: string | null;
}

export interface RepoView {
  /** `host/owner/name`, never with a username, token or password. */
  remote: string;
  provider: 'github' | 'gitlab' | 'bitbucket' | 'other';
  /** `owner/name` when the path has one. */
  slug: string | null;
  /** True when a CI workflow in the repo runs kaas-qa. */
  ci: boolean;
}

export type StepId = 'app' | 'environments' | 'repo';

export interface OnboardingStep {
  id: StepId;
  label: string;
  done: boolean;
  /** Where the step is done: the dashboard setup form, or the repo step on the onboarding page. */
  href: string;
}

export interface AppsBody {
  apps: AppView[];
  repo: RepoView | null;
  onboarding: { done: boolean; next: StepId | null; steps: OnboardingStep[] };
  error?: string;
}

/** A URL with any username and password removed. Anything that is not an http(s) URL becomes ''. */
export function safeUrl(raw: string): string {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    u.username = '';
    u.password = '';
    return u.toString();
  } catch {
    return '';
  }
}

export function appsOf(setup: ProjectSetup): AppView[] {
  if (!setup.app) return [];
  const url = safeUrl(setup.app.url);
  if (!url) return [];
  const environments = setup.environments
    .map((e) => ({ id: e.id, name: e.name, url: safeUrl(e.url), default: e.default === true }))
    .filter((e) => e.url);
  const def = environments.find((e) => e.default) ?? environments[0];
  const name = setup.app.name || new URL(url).host;
  return [{ id: slug(name) || 'app', name, url, environments, default_environment: def?.id ?? null }];
}

/**
 * Turns a git remote into `host/path` with no credentials: `https://x:tok@github.com/a/b.git` and
 * `git@github.com:a/b.git` both give `github.com/a/b`. Returns undefined for a local path or anything unreadable.
 */
export function parseRemote(raw: string): Omit<RepoView, 'ci'> | undefined {
  const s = raw.trim();
  let host: string;
  let path: string;
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/)(.+)$/.exec(s);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      if (u.protocol === 'file:') return undefined;
      host = u.hostname;
      path = u.pathname;
    } catch {
      return undefined;
    }
  } else if (scp) {
    host = scp[1] as string;
    path = scp[2] as string;
  } else return undefined;
  path = path.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');
  if (!host || !path) return undefined;
  host = host.toLowerCase();
  const provider = /(^|\.)github\.com$/.test(host) ? 'github' : /(^|\.)gitlab\.com$/.test(host) ? 'gitlab' : /(^|\.)bitbucket\.org$/.test(host) ? 'bitbucket' : 'other';
  const parts = path.split('/').filter(Boolean);
  return { remote: `${host}/${parts.join('/')}`, provider, slug: parts.length >= 2 ? parts.slice(-2).join('/') : null };
}

/** The `origin` url in a git config file, or the first remote's when there is no origin. */
export function remoteUrl(gitConfig: string): string | undefined {
  const remotes: { name: string; url?: string }[] = [];
  let cur: { name: string; url?: string } | undefined;
  for (const line of gitConfig.split(/\r?\n/)) {
    const sec = /^\s*\[\s*([^\s\]]+)(?:\s+"([^"]*)")?\s*\]/.exec(line);
    if (sec) {
      cur = sec[1] === 'remote' && sec[2] !== undefined ? { name: sec[2] } : undefined;
      if (cur) remotes.push(cur);
      continue;
    }
    const kv = /^\s*url\s*=\s*(.+?)\s*$/.exec(line);
    if (cur && kv && cur.url === undefined) cur.url = kv[1];
  }
  const withUrl = remotes.filter((r) => r.url);
  return (withUrl.find((r) => r.name === 'origin') ?? withUrl[0])?.url;
}

/** The repo's git directory: `.git`, or where a `.git` file (a worktree or submodule) points. */
function gitDir(root: string): string | undefined {
  const dot = join(root, '.git');
  if (!existsSync(dot)) return undefined;
  if (statSync(dot).isDirectory()) return dot;
  const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(dot, 'utf8'));
  if (!m) return undefined;
  const dir = (m[1] as string).trim();
  return isAbsolute(dir) ? dir : resolve(root, dir);
}

function readText(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

/** True when a GitHub workflow or .gitlab-ci.yml mentions kaas-qa. */
export function hasCi(root: string): boolean {
  const flows = join(root, '.github', 'workflows');
  const files = existsSync(flows) ? readdirSync(flows).filter((f) => /\.ya?ml$/.test(f)).map((f) => join(flows, f)) : [];
  files.push(join(root, '.gitlab-ci.yml'));
  return files.some((f) => /kaas-qa/.test(readText(f)));
}

export function readRepo(root: string): RepoView | null {
  let dir: string | undefined;
  try {
    dir = gitDir(root);
  } catch {
    return null;
  }
  if (!dir) return null;
  // A worktree's own config has no remotes; they live in the common dir.
  const common = readText(join(dir, 'commondir')).trim();
  const url = remoteUrl(readText(join(dir, 'config'))) ?? (common ? remoteUrl(readText(join(resolve(dir, common), 'config'))) : undefined);
  const parsed = url ? parseRemote(url) : undefined;
  return parsed ? { ...parsed, ci: hasCi(root) } : null;
}

export function onboarding(apps: AppView[], repo: RepoView | null): AppsBody['onboarding'] {
  const steps: OnboardingStep[] = [
    { id: 'app', label: 'Add your app', done: apps.length > 0, href: '/setup/app' },
    { id: 'environments', label: 'Add an environment', done: apps.some((a) => a.environments.length > 0), href: '/setup/environments' },
    { id: 'repo', label: 'Connect your repo', done: !!repo?.ci, href: '/onboarding/#repo' },
  ];
  const next = steps.find((s) => !s.done)?.id ?? null;
  return { done: next === null, next, steps };
}

export function appsBody(root: string): AppsBody {
  const r = readSetup(root);
  const apps = appsOf(r.setup);
  const repo = readRepo(root);
  return { apps, repo, onboarding: onboarding(apps, repo), ...(r.error ? { error: 'The config file cannot be read.' } : {}) };
}

const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/apps',
  scope: 'run.read',
  handler: ({ store }) => ({ body: appsBody(store.root) }),
};
export default route;
