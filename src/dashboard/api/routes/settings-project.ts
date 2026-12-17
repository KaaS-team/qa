/**
 * Project settings for the web app's Settings page: models (gateway, routing per step, spend caps), observability
 * (the Langfuse link), integrations (chat notifications, the bug tracker) and secrets.
 *
 * Secrets are write only. The body names where each secret lives (a file path or an environment variable) and,
 * for a file, whether it holds anything. It never reads a secret file and never copies a value out of the config:
 * every field is picked by name, URLs lose their user info, query and fragment, and a key that holds a secret
 * inline is reported by its path alone, so the operator can move it to a file.
 */
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { SpendLedger } from '../../../runner/budget.ts';
import { CONFIG_FILE, loadConfig } from '../../../runner/run.ts';
import { readSetup } from '../../pages/setup-config.ts';
import type { ApiRoute } from '../types.ts';

export const STEPS = ['plan', 'act', 'judge', 'triage'] as const;

export interface SecretRef {
  /** What the secret is for, in plain words. */
  label: string;
  /** The config key that names it, such as `model.apiKeyFile`. */
  key: string;
  /** `file`: a path on the dashboard host. `env`: an environment variable where tests run. */
  kind: 'file' | 'env';
  /** The path or variable name as written in the config. A ref, never the value. */
  ref: string;
  /** For a file ref, whether the file exists and is not empty. Unknown for an env ref, which resolves at run time. */
  set: boolean | null;
}

export interface ModelSettings {
  provider: string;
  model: string | null;
  base_url: string | null;
  routes: { step: string; model: string }[];
  prices: { model: string; input_per_mtok: number; output_per_mtok: number }[];
  budget_usd: number | null;
  spent_usd: number;
}

export interface ProjectSettings {
  exists: boolean;
  error?: string;
  models: ModelSettings;
  observability: { langfuse: { host: string | null; trace_url: string | null; enabled: boolean } };
  integrations: {
    notify: { kind: 'slack' | 'teams'; run_url: string | null; configured: boolean } | null;
    tracker: { tracker: string; destination: string | null; site: string | null; configured: boolean } | null;
  };
  secrets: SecretRef[];
  /** Config keys that hold a secret inline. Paths only. */
  warnings: string[];
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Scheme, host, port and path only: user info, query and fragment can carry a token, so they never leave. */
export function safeUrl(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`;
}

/** A plain identifier (a model id, a project key). Anything long or odd is dropped rather than risk echoing a key. */
const ident = (v: unknown): string | null => {
  const s = str(v);
  return s && s.length <= 128 && /^[\w.:@/-]+$/.test(s) ? s : null;
};

function fileSet(root: string, ref: string): boolean {
  try {
    const p = resolve(root, ref);
    return existsSync(p) && statSync(p).isFile() && statSync(p).size > 0;
  } catch {
    return false;
  }
}

/** A key whose name says it holds a secret, and is not itself a ref (`...File`, `..._file`, `..._ref`). */
const SECRETISH = /(key|token|secret|password|passwd|webhook|credential|auth)$/i;
const REFISH = /(file|ref|_url|Url)$/i;

function inlineSecrets(v: unknown, path: string, out: string[]): void {
  if (Array.isArray(v)) return v.forEach((x, i) => inlineSecrets(x, `${path}[${i}]`, out));
  for (const [k, x] of Object.entries(obj(v))) {
    const p = path ? `${path}.${k}` : k;
    if (typeof x === 'string' && x && SECRETISH.test(k) && !REFISH.test(k)) out.push(p);
    else if (x && typeof x === 'object') inlineSecrets(x, p, out);
  }
}

export function projectSettings(root: string): ProjectSettings {
  let raw: Record<string, unknown> = {};
  let error: string | undefined;
  const exists = existsSync(resolve(root, CONFIG_FILE));
  if (exists) {
    try {
      raw = obj(loadConfig(root));
    } catch {
      error = 'The config file cannot be read.';
    }
  }
  const secrets: SecretRef[] = [];
  const fileRef = (label: string, key: string, v: unknown) => {
    const ref = str(v);
    if (ref) secrets.push({ label, key, kind: 'file', ref, set: fileSet(root, ref) });
  };

  const m = obj(raw.model);
  const provider = str(m.provider) || 'claude-cli';
  const routes = obj(m.routes);
  const ledgerId = provider === 'gateway' || provider === 'claude-api' ? provider : null;
  const models: ModelSettings = {
    provider: ident(provider) ?? 'unknown',
    model: ident(m.model),
    base_url: safeUrl(m.baseUrl),
    routes: STEPS.flatMap((step) => (ident(routes[step]) ? [{ step, model: ident(routes[step]) as string }] : [])),
    prices: Object.entries(obj(m.prices)).flatMap(([model, p]) => {
      const id = ident(model);
      const i = num(obj(p).inputPerMTok);
      const o = num(obj(p).outputPerMTok);
      return id && i !== null && o !== null ? [{ model: id, input_per_mtok: i, output_per_mtok: o }] : [];
    }),
    budget_usd: num(m.budgetUsd),
    spent_usd: ledgerId ? Math.round(new SpendLedger(root).spentUsd(ledgerId) * 10000) / 10000 : 0,
  };
  fileRef('Model API key', 'model.apiKeyFile', m.apiKeyFile);

  const l = obj(obj(raw.observe).langfuse);
  const host = safeUrl(l.host);
  fileRef('Langfuse public key', 'observe.langfuse.publicKeyFile', l.publicKeyFile);
  fileRef('Langfuse secret key', 'observe.langfuse.secretKeyFile', l.secretKeyFile);
  const enabled = !!host && !!str(l.publicKeyFile) && !!str(l.secretKeyFile) && fileSet(root, str(l.publicKeyFile)) && fileSet(root, str(l.secretKeyFile));

  const n = obj(raw.notify);
  const hasNotify = Object.keys(n).length > 0;
  fileRef('Chat webhook URL', 'notify.webhook_file', n.webhook_file);
  const t = obj(raw.tracker);
  const tracker = ident(t.tracker);
  fileRef('Bug tracker token', 'tracker.tokenFile', t.tokenFile);

  const setup = readSetup(root).setup;
  for (const login of setup.logins) {
    secrets.push({ label: `Login ${login.persona}`, key: `logins.${login.id}.secret_ref`, kind: 'env', ref: login.secret_ref, set: null });
    if (login.totp_ref) secrets.push({ label: `Login ${login.persona} TOTP seed`, key: `logins.${login.id}.totp_ref`, kind: 'env', ref: login.totp_ref, set: null });
  }
  if (setup.inbox?.header_ref) secrets.push({ label: 'Inbox auth header', key: 'inbox.header_ref', kind: 'env', ref: setup.inbox.header_ref, set: null });

  const warnings: string[] = [];
  inlineSecrets(raw, '', warnings);

  return {
    exists,
    ...(error ? { error } : {}),
    models,
    observability: { langfuse: { host, trace_url: host ? `${host}/trace/{trace}` : null, enabled } },
    integrations: {
      notify: hasNotify
        ? { kind: n.kind === 'teams' ? 'teams' : 'slack', run_url: safeUrl(n.run_url), configured: !!str(n.webhook_file) && fileSet(root, str(n.webhook_file)) }
        : null,
      tracker: tracker
        ? {
            tracker,
            destination: ident(t.project) ?? ident(t.teamId),
            site: safeUrl(t.site) ?? ident(t.site),
            configured: !!str(t.tokenFile) && fileSet(root, str(t.tokenFile)),
          }
        : null,
    },
    secrets,
    warnings,
  };
}

/** Settings guards project config, so it needs settings.write like `/api/v1/settings`. */
const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/settings/project',
  scope: 'settings.write',
  handler({ store }) {
    return { body: projectSettings(store.root) };
  },
};
export default route;
