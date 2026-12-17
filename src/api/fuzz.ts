/**
 * API fuzzing from an OpenAPI document with Schemathesis. `st` runs as a binary through resolveTool, writes a JUnit
 * report, and every failed check becomes one finding.v1 (mode api). Auth headers are read from a file named in
 * `kaas-qa.config.json` and handed to `st` in a private config file, never on the command line, never logged.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import type { FindingV1 } from '../contracts/index.ts';
import { resolveTool, runTool, writeFindings } from '../modes/index.ts';
import { assertSafeTarget, type AllowEntry, type Resolver } from '../net/index.ts';
import { isEntry, loadEntries, loadLoadConfig } from '../load/config.ts';
import { loadConfig } from '../runner/run.ts';

export type FuzzKind = 'server-error' | 'schema-mismatch' | 'status-code' | 'response-time' | 'api-check';

export interface FuzzFailure {
  method: string;
  path: string;
  kind: FuzzKind;
  /** Schemathesis check name, such as not_a_server_error. */
  check: string;
  message: string;
}

const CHECKS: { check: string; kind: FuzzKind; test: RegExp }[] = [
  { check: 'not_a_server_error', kind: 'server-error', test: /not_a_server_error|server error|\b5\d\d\b/i },
  { check: 'response_schema_conformance', kind: 'schema-mismatch', test: /schema|content[- ]type|conformance|required property/i },
  { check: 'status_code_conformance', kind: 'status-code', test: /status code|undocumented|unsupported method/i },
  { check: 'max_response_time', kind: 'response-time', test: /response time|max_response_time|exceeded/i },
];
const SEVERITY: Record<FuzzKind, FindingV1['severity']> = {
  'server-error': 'major',
  'schema-mismatch': 'major',
  'status-code': 'minor',
  'response-time': 'minor',
  'api-check': 'minor',
};

const unescape = (s: string) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(Number(n))).replace(/&amp;/g, '&');

/** Reads failed testcases from a Schemathesis JUnit report. Passed and skipped cases are ignored. */
export function parseJunit(xml: string): FuzzFailure[] {
  const out: FuzzFailure[] = [];
  const re = /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g;
  for (const m of xml.matchAll(re)) {
    const attrs = m[1] ?? '';
    const body = m[2] ?? '';
    const fail = /<(failure|error)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/.exec(body);
    if (!fail) continue;
    const name = unescape(/\bname="([^"]*)"/.exec(attrs)?.[1] ?? '');
    const op = /^([A-Z]+)\s+(\S+)/.exec(name.trim());
    if (!op) continue;
    const message = unescape(`${/\bmessage="([^"]*)"/.exec(fail[2] ?? '')?.[1] ?? ''}\n${fail[3] ?? ''}`).trim();
    const hit = CHECKS.find((c) => c.test.test(message));
    out.push({ method: op[1]!, path: op[2]!, kind: hit?.kind ?? 'api-check', check: hit?.check ?? 'other', message });
  }
  return out;
}

/** One finding per method, path and check, so repeated examples of one bug do not flood the list. */
export function toFindings(failures: FuzzFailure[], runId: string, secrets: string[] = []): FindingV1[] {
  const seen = new Map<string, FindingV1>();
  const scrub = (s: string) => secrets.filter(Boolean).reduce((acc, v) => acc.split(v).join('[redacted]'), s);
  for (const f of failures) {
    const fingerprint = `api:${f.method} ${f.path}:${f.check}`;
    if (seen.has(fingerprint)) continue;
    const id = `fuzz-${createHash('sha256').update(fingerprint).digest('hex').slice(0, 12)}`;
    seen.set(fingerprint, {
      schema: 'finding.v1',
      id,
      run_id: runId,
      mode: 'api',
      kind: f.kind,
      severity: SEVERITY[f.kind],
      title: `${f.method} ${f.path} failed the ${f.check} check`,
      detail: scrub(f.message).slice(0, 4000),
      fingerprint,
      location: { endpoint: `${f.method} ${f.path}` },
      evidence_refs: [],
    });
  }
  return [...seen.values()];
}

export interface FuzzOptions {
  /** OpenAPI file path (relative to cwd) or an http(s) URL. */
  spec: string;
  baseUrl: string;
  runId?: string;
  maxExamples?: number;
  env?: NodeJS.ProcessEnv;
  /** Host resolver for the private-address check. Tests inject one; the default is the system resolver. */
  resolver?: Resolver;
}

export interface FuzzResult {
  runId: string;
  findings: FindingV1[];
  written: string[];
}

/** Auth headers from the file the config names (`fuzz.auth_headers_file`, a JSON object of header name to value). */
export function readAuthHeaders(cwd: string): Record<string, string> {
  const cfg = loadConfig(cwd) as { fuzz?: { auth_headers_file?: unknown } };
  const file = cfg.fuzz?.auth_headers_file;
  if (typeof file !== 'string' || !file) return {};
  const path = resolve(cwd, file);
  if (!existsSync(path)) throw new Error(`fuzz.auth_headers_file ${file} does not exist.`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error(`fuzz.auth_headers_file ${file} is not valid JSON.`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`fuzz.auth_headers_file ${file} must be a JSON object of header names and values.`);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed)) {
    if (typeof v !== 'string' || /[\r\n"\\]/.test(k + v)) throw new Error(`fuzz.auth_headers_file ${file}: header ${JSON.stringify(k)} must be a plain string.`);
    out[k] = v;
  }
  return out;
}

const toml = (s: string) => JSON.stringify(s);

/** Hosts fuzz may hit: the load allowlist (base URL and `allowHosts`) plus `fuzz.allowHosts`. Empty with no config. */
export function fuzzAllowlist(cwd: string): AllowEntry[] {
  const extra = (loadConfig(cwd) as { fuzz?: { allowHosts?: unknown } }).fuzz?.allowHosts;
  return [...loadEntries(loadLoadConfig(cwd)), ...(Array.isArray(extra) ? extra.filter(isEntry) : [])];
}

export async function runFuzz(cwd: string, opts: FuzzOptions): Promise<FuzzResult> {
  if (!/^https?:\/\//.test(opts.baseUrl)) throw new Error('--base-url must be an http(s) URL.');
  const isUrl = /^https?:\/\//.test(opts.spec);
  // Same rule as load and scan: allowlisted by name, no private resolution, closed with no config.
  const allow = fuzzAllowlist(cwd);
  await assertSafeTarget(opts.baseUrl, allow, opts.resolver);
  if (isUrl) await assertSafeTarget(opts.spec, allow, opts.resolver);
  const spec = isUrl ? opts.spec : resolve(cwd, opts.spec);
  if (!isUrl && !existsSync(spec)) throw new Error(`${opts.spec} does not exist.`);
  const bin = resolveTool('schemathesis', opts.env);
  const headers = readAuthHeaders(cwd);
  const runId = opts.runId ?? `fuzz-${new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14)}`;
  const work = mkdtempSync(join(tmpdir(), 'kaas-qa-fuzz-'));
  try {
    const args = ['run', spec, '--url', opts.baseUrl, '--report', 'junit', '--report-dir', work];
    if (opts.maxExamples) args.push('--max-examples', String(Math.floor(opts.maxExamples)));
    if (Object.keys(headers).length) {
      // A 0600 config file in a private temp dir: the values never appear in argv, `ps` or our output.
      const cfg = join(work, 'schemathesis.toml');
      writeFileSync(cfg, `[headers]\n${Object.entries(headers).map(([k, v]) => `${toml(k)} = ${toml(v)}`).join('\n')}\n`, { mode: 0o600 });
      args.unshift('--config-file', cfg);
    }
    const res = await runTool(bin, args, { cwd, ...(opts.env ? { env: opts.env } : {}) });
    if (res.timedOut) throw new Error('schemathesis timed out.');
    const reports = readdirSync(work).filter((f) => f.endsWith('.xml'));
    // Exit 1 means checks failed; anything else without a report is a tool error.
    if (reports.length === 0 && res.code !== 0) {
      const secrets = Object.values(headers);
      const tail = secrets.reduce((a, v) => a.split(v).join('[redacted]'), res.stderr.trim().split('\n').slice(-5).join('\n'));
      throw new Error(`schemathesis exited ${res.code} without a report.${tail ? `\n${tail}` : ''}`);
    }
    const failures = reports.flatMap((f) => parseJunit(readFileSync(join(work, f), 'utf8')));
    const findings = toFindings(failures, runId, Object.values(headers));
    return { runId, findings, written: writeFindings(cwd, findings) };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** A spec path from an untrusted caller: a URL, or a relative path that stays inside the workspace. */
export function workspaceSpec(spec: string): string {
  if (/^https?:\/\//.test(spec)) return spec;
  if (isAbsolute(spec) || spec.split(/[\\/]/).includes('..')) throw new Error('spec must be an http(s) URL or a path inside the project.');
  return spec;
}

