/** Load config: the `load` key of kaas-qa.config.json. Targets must be the base URL or an allowlisted host. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertSafeTarget, type AllowEntry, type Resolver } from '../net/index.ts';

export interface LoadConfig {
  /** The system under test. Its host is always allowed. */
  baseUrl?: string;
  /** Extra hosts (host or host:port) a load run may hit. */
  allowHosts: AllowEntry[];
  /** Latency limit for the 95th percentile, in milliseconds. */
  p95Ms: number;
  /** Largest share of failed requests, 0 to 1. */
  errorRate: number;
  vus: number;
  durationSeconds: number;
}

export const LOAD_DEFAULTS: LoadConfig = { allowHosts: [], p95Ms: 800, errorRate: 0.01, vus: 10, durationSeconds: 60 };

/** A host string, or `{ host, allowPrivate }`. */
export function isEntry(h: unknown): h is AllowEntry {
  return typeof h === 'string' || (typeof h === 'object' && h !== null && typeof (h as { host?: unknown }).host === 'string');
}

export function loadLoadConfig(cwd: string): LoadConfig {
  const file = join(cwd, 'kaas-qa.config.json');
  if (!existsSync(file)) return { ...LOAD_DEFAULTS };
  const raw = ((JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>)['load'] ?? {}) as Record<string, unknown>;
  const num = (k: string, d: number) => (typeof raw[k] === 'number' && (raw[k] as number) > 0 ? (raw[k] as number) : d);
  return {
    ...(typeof raw['baseUrl'] === 'string' ? { baseUrl: raw['baseUrl'] } : {}),
    allowHosts: Array.isArray(raw['allowHosts']) ? raw['allowHosts'].filter(isEntry) : [],
    p95Ms: num('p95Ms', LOAD_DEFAULTS.p95Ms),
    errorRate: num('errorRate', LOAD_DEFAULTS.errorRate),
    vus: num('vus', LOAD_DEFAULTS.vus),
    durationSeconds: num('durationSeconds', LOAD_DEFAULTS.durationSeconds),
  };
}

/** Throws when the target's host is neither the configured base URL's host nor allowlisted. Fails closed with no config. */
export function assertAllowed(target: string, cfg: LoadConfig): URL {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    throw new Error(`target ${target} is not a valid URL.`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`target ${target} must be http or https.`);
  const allowed = new Set(cfg.allowHosts.map((h) => (typeof h === 'string' ? h : h.host).toLowerCase()));
  if (cfg.baseUrl) {
    try {
      allowed.add(new URL(cfg.baseUrl).host.toLowerCase());
    } catch {
      throw new Error('load.baseUrl in kaas-qa.config.json is not a valid URL.');
    }
  }
  if (!allowed.has(url.host.toLowerCase()) && !allowed.has(url.hostname.toLowerCase())) {
    throw new Error(`target host ${url.host} is not the configured base URL or in load.allowHosts. Refusing to load it.`);
  }
  return url;
}

/** The allowlist as guard entries: `allowHosts` plus the base URL's host. */
export function loadEntries(cfg: LoadConfig): AllowEntry[] {
  const out: AllowEntry[] = [...cfg.allowHosts];
  if (cfg.baseUrl) {
    try {
      out.push(new URL(cfg.baseUrl).host);
    } catch {
      throw new Error('load.baseUrl in kaas-qa.config.json is not a valid URL.');
    }
  }
  return out;
}

/** The name check of `assertAllowed`, then the shared guard: the host must not resolve to a private address. */
export async function assertAllowedResolved(target: string, cfg: LoadConfig, resolver?: Resolver): Promise<URL> {
  assertAllowed(target, cfg);
  return assertSafeTarget(target, loadEntries(cfg), resolver);
}
