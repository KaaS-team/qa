/**
 * Project setup as it lives in kaas-qa.config.json: the app, its environments with test data overrides,
 * test logins with an optional TOTP seed, and the test inbox. Logins and inbox headers hold secret
 * refs only (the name of an environment variable), never the secret, so the page never shows one.
 * Other keys in the file (model, coverage) are kept as they are on every write.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TestDataConfig } from '../../auth-data/data.ts';
import { CONFIG_FILE } from '../../runner/run.ts';

export interface AppSetup {
  name: string;
  url: string;
}

export interface EnvironmentSetup {
  id: string;
  name: string;
  url: string;
  default?: boolean;
}

export interface LoginSetup {
  id: string;
  persona: string;
  /** Secret ref holding the username and password. Matches knowledge.v1 logins. */
  secret_ref: string;
  /** Secret ref holding the base32 TOTP seed, for logins behind two-factor. */
  totp_ref?: string;
  /** Address the login receives email at, read through the inbox. */
  email?: string;
  /** Environment ids this login works on. Empty means all. */
  environments?: string[];
}

export interface InboxSetup {
  provider: 'mailpit' | 'http';
  url: string;
  /** Secret ref for an auth header, for the http provider. */
  header_ref?: string;
  /** Address pattern for test users, `{persona}` is replaced. */
  address?: string;
}

export interface ProjectSetup {
  app?: AppSetup;
  environments: EnvironmentSetup[];
  logins: LoginSetup[];
  inbox?: InboxSetup;
  data: TestDataConfig;
}

export interface SetupRead {
  setup: ProjectSetup;
  /** Set when the file exists but cannot be read, so the page shows an error instead of an empty form. */
  error?: string;
  exists: boolean;
}

const configPath = (root: string) => join(root, CONFIG_FILE);

function readRaw(root: string): { raw: Record<string, unknown>; error?: string; exists: boolean } {
  const path = configPath(root);
  if (!existsSync(path)) return { raw: {}, exists: false };
  try {
    const v = JSON.parse(readFileSync(path, 'utf8'));
    if (!v || typeof v !== 'object' || Array.isArray(v)) return { raw: {}, exists: true, error: `${CONFIG_FILE} is not a JSON object.` };
    return { raw: v as Record<string, unknown>, exists: true };
  } catch {
    return { raw: {}, exists: true, error: `${CONFIG_FILE} is not valid JSON.` };
  }
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);

function strMap(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(obj(v))) if (typeof x === 'string') out[k] = x;
  return out;
}

export function readSetup(root: string): SetupRead {
  const { raw, error, exists } = readRaw(root);
  const app = obj(raw.app);
  const inbox = obj(raw.inbox);
  const data = obj(raw.data);
  const sets: Record<string, Record<string, string>> = {};
  for (const [k, v] of Object.entries(obj(data.sets))) sets[k] = strMap(v);
  const envData: Record<string, Record<string, Record<string, string>>> = {};
  for (const [env, v] of Object.entries(obj(data.environments))) {
    envData[env] = {};
    for (const [set, kv] of Object.entries(obj(v))) envData[env][set] = strMap(kv);
  }
  const setup: ProjectSetup = {
    app: str(app.url) ? { name: str(app.name), url: str(app.url) } : undefined,
    environments: arr(raw.environments)
      .filter((e) => str(e.id) && str(e.url))
      .map((e) => ({ id: str(e.id), name: str(e.name) || str(e.id), url: str(e.url), ...(e.default === true ? { default: true } : {}) })),
    logins: arr(raw.logins)
      .filter((l) => str(l.id) && str(l.secret_ref))
      .map((l) => ({
        id: str(l.id),
        persona: str(l.persona) || str(l.id),
        secret_ref: str(l.secret_ref),
        ...(str(l.totp_ref) ? { totp_ref: str(l.totp_ref) } : {}),
        ...(str(l.email) ? { email: str(l.email) } : {}),
        ...(Array.isArray(l.environments) ? { environments: l.environments.filter((x): x is string => typeof x === 'string') } : {}),
      })),
    inbox:
      (inbox.provider === 'mailpit' || inbox.provider === 'http') && str(inbox.url)
        ? {
            provider: inbox.provider,
            url: str(inbox.url),
            ...(str(inbox.header_ref) ? { header_ref: str(inbox.header_ref) } : {}),
            ...(str(inbox.address) ? { address: str(inbox.address) } : {}),
          }
        : undefined,
    data: { sets, ...(Object.keys(envData).length ? { environments: envData } : {}) },
  };
  return { setup, error, exists };
}

/** Writes the setup keys and keeps every other key. Refuses to overwrite a file it could not read. */
export function writeSetup(root: string, patch: Partial<ProjectSetup>): void {
  const { raw, error } = readRaw(root);
  if (error) throw new Error(error);
  const next: Record<string, unknown> = { ...raw };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete next[k];
    else next[k] = v;
  }
  const path = configPath(root);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(tmp, path);
}

/** The four first-run steps, and whether each is done. */
export function setupProgress(s: ProjectSetup): { id: 'app' | 'environments' | 'logins' | 'inbox'; done: boolean }[] {
  return [
    { id: 'app', done: !!s.app },
    { id: 'environments', done: s.environments.length > 0 },
    { id: 'logins', done: s.logins.length > 0 },
    { id: 'inbox', done: !!s.inbox },
  ];
}

// ---- validation, shared by the forms ----

export const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
/**
 * A secret ref is an environment variable name with at least one underscore, like QA_SHOPPER_LOGIN.
 * Anything else is treated as a pasted secret. The underscore matters: a base32 TOTP seed is also
 * capitals and digits, but never has one.
 */
export const SECRET_REF = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;

/** Turns a name into an id: "Staging EU" becomes "staging-eu". */
export const slug = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

export function checkUrl(v: string, opts: { template?: boolean } = {}): string | undefined {
  if (!v) return 'Enter a URL.';
  try {
    const u = new URL(opts.template ? v.replace('{to}', 'x') : v);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'Use an http or https URL.';
    if (u.username || u.password) return 'Leave the username and password out of the URL. Add them as a test login instead.';
  } catch {
    return 'Enter a full URL, for example https://staging.example.com.';
  }
  return undefined;
}

export function checkRef(v: string, required: boolean): string | undefined {
  if (!v) return required ? 'Enter the name of the environment variable that holds it.' : undefined;
  if (v.length > 64 || !SECRET_REF.test(v)) return 'Enter a variable name in capitals, like QA_SHOPPER_LOGIN. Never paste the secret itself here.';
  return undefined;
}

/**
 * Parses "set.key = value" lines into data overrides. Returns the overrides and the first bad line number.
 */
export function parseOverrides(text: string): { value: Record<string, Record<string, string>>; badLine?: number } {
  const value: Record<string, Record<string, string>> = {};
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? '').trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^([\w-]+)\.([\w-]+)\s*=\s*(.*)$/.exec(line);
    if (!m) return { value, badLine: i + 1 };
    const [, set, key, v] = m as unknown as [string, string, string, string];
    (value[set] ??= {})[key] = v;
  }
  return { value };
}

export const formatOverrides = (o: Record<string, Record<string, string>> | undefined): string =>
  Object.entries(o ?? {})
    .flatMap(([set, kv]) => Object.entries(kv).map(([k, v]) => `${set}.${k} = ${v}`))
    .join('\n');

/** The sample setup for `--demo`. Secret refs only. */
export function seedSetup(root: string): void {
  writeSetup(root, {
    app: { name: 'Acme Shop', url: 'https://acme-shop.test' },
    environments: [
      { id: 'production', name: 'Production', url: 'https://acme-shop.test' },
      { id: 'staging', name: 'Staging', url: 'https://staging.acme-shop.test', default: true },
      { id: 'preview', name: 'Pull request previews', url: 'https://preview.acme-shop.test' },
    ],
    logins: [
      { id: 'shopper', persona: 'Shopper', secret_ref: 'QA_SHOPPER_LOGIN', email: 'qa+shopper@inbox.acme-shop.test' },
      { id: 'admin', persona: 'Store admin', secret_ref: 'QA_ADMIN_LOGIN', totp_ref: 'QA_ADMIN_TOTP', environments: ['staging', 'preview'] },
    ],
    inbox: { provider: 'mailpit', url: 'http://localhost:8025', address: 'qa+{persona}@inbox.acme-shop.test' },
    data: {
      sets: { signup: { name: 'Ada Park', company: 'Acme' }, card: { number: '4242 4242 4242 4242' } },
      environments: { staging: { signup: { name: 'Ada Staging' } }, preview: { card: { number: '4000 0000 0000 0077' } } },
    },
  });
}
