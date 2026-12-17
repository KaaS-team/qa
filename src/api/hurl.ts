/**
 * Plain-English API flows to Hurl. A `*.api.md` file describes a flow ("create an order, then fetch it"); the model
 * writes the `.hurl` file; the `hurl` binary runs it; failures become finding.v1; each step is exported as a cURL
 * line with every secret masked. A negative case (expect 401) is just `HTTP 401`, so when the API answers 401 it passes.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import type { FindingV1 } from '../contracts/index.ts';
import { redactText } from '../redact/index.ts';
import type { ModelClient } from '../runner/model.ts';
import { resolveTool, runTool, writeFindings } from '../modes/index.ts';

export const API_DIR = join('.kaas-qa', 'api');

export interface Flow {
  /** File-safe id: the file name without `.api.md`. */
  id: string;
  /** Path relative to the project folder. */
  path: string;
  text: string;
}

/** Finds `*.api.md` files under each path, or the file itself. Sorted for stable runs. */
export function findFlows(paths: string[], cwd: string): Flow[] {
  const files: string[] = [];
  const walk = (p: string) => {
    if (statSync(p).isDirectory()) for (const f of readdirSync(p).sort()) walk(join(p, f));
    else if (p.endsWith('.api.md')) files.push(p);
  };
  for (const p of paths) {
    const abs = resolve(cwd, p);
    if (!existsSync(abs)) throw new Error(`${p} does not exist.`);
    walk(abs);
  }
  if (files.length === 0) throw new Error('No *.api.md flows found.');
  return files.map((f) => ({
    id: basename(f, '.api.md').replace(/[^A-Za-z0-9._-]/g, '-'),
    path: relative(cwd, f),
    text: readFileSync(f, 'utf8'),
  }));
}

const SYSTEM =
  'You write Hurl test files (https://hurl.dev). Reply with the .hurl file only, no prose and no code fences. ' +
  'Use {{base_url}} for the host. Take secrets from variables such as {{token}}, never write one in the file. ' +
  'A case that expects a refusal asserts the refusal, for example `HTTP 401`.';

/** The exact prompt sent to the model for one flow. Exported so tests can record against it. */
export function compilePrompt(flow: Flow): string {
  return `Write a Hurl file for this API flow.\n\n${flow.text.trim()}\n`;
}

function stripFences(text: string): string {
  const m = /^```[a-z]*\n([\s\S]*?)\n```\s*$/.exec(text.trim());
  return (m ? m[1]! : text).trim() + '\n';
}

/** Asks the model for the .hurl text. Refuses a reply that has no request line, so a chatty answer never runs. */
export async function compileFlow(flow: Flow, model: ModelClient): Promise<string> {
  const reply = await model.complete({ system: SYSTEM, prompt: compilePrompt(flow) });
  const hurl = stripFences(reply.text);
  if (!/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\S+/m.test(hurl)) throw new Error(`${flow.path}: the model did not return a Hurl file.`);
  return hurl;
}

export interface CurlStep {
  step: number;
  line: string;
}

const HEADER_SECRET = /^(authorization|cookie|set-cookie|x-api-key|x-auth-token|proxy-authorization)$/i;
const SECRET_KEY = /(password|passwd|secret|token|api[_-]?key|authorization|card|cvv|ssn)/i;
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** Masks a bearer token, a secret header, a secret JSON field and anything the shared redactor catches. */
export function maskSecrets(text: string): string {
  const jsonMasked = text.replace(/("([^"\\]*)"\s*:\s*)"((?:[^"\\]|\\.)*)"/g, (m, head: string, key: string) =>
    SECRET_KEY.test(key) ? `${head}"[REDACTED]"` : m,
  );
  return redactText(jsonMasked);
}

/** Turns a Hurl file into one cURL line per request. Secrets are masked in the line, never kept. */
export function toCurl(hurl: string): CurlStep[] {
  const steps: CurlStep[] = [];
  const lines = hurl.split('\n');
  let i = 0;
  while (i < lines.length) {
    const req = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\S+)/.exec(lines[i]!);
    if (!req) {
      i++;
      continue;
    }
    const [, method, url] = req as unknown as [string, string, string];
    const parts = ['curl', '-X', method, quote(maskSecrets(url))];
    i++;
    for (; i < lines.length && /^[A-Za-z0-9-]+:\s*\S/.test(lines[i]!); i++) {
      const [name, ...rest] = lines[i]!.split(':');
      const value = rest.join(':').trim();
      parts.push('-H', quote(`${name}: ${HEADER_SECRET.test(name!.trim()) ? '[REDACTED]' : maskSecrets(value)}`));
    }
    const body: string[] = [];
    while (i < lines.length && !/^HTTP\b/.test(lines[i]!) && !/^\[\w+\]/.test(lines[i]!) && !/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s/.test(lines[i]!)) {
      if (lines[i]!.trim() !== '') body.push(lines[i]!);
      i++;
    }
    if (body.length) parts.push('-d', quote(maskSecrets(body.join('\n'))));
    steps.push({ step: steps.length, line: parts.join(' ') });
  }
  return steps;
}

export interface FlowResult {
  flow: string;
  passed: boolean;
  findings: FindingV1[];
  hurlPath: string;
  curlPath: string;
}

interface Assert {
  success?: boolean;
  line?: number;
  message?: string;
}
interface Entry {
  index?: number;
  line?: number;
  calls?: { request?: { method?: string; url?: string }; response?: { status?: number } }[];
  asserts?: Assert[];
}
interface Report {
  filename?: string;
  success?: boolean;
  entries?: Entry[];
}

function readReport(dir: string): Report[] {
  const p = join(dir, 'report.json');
  if (!existsSync(p)) return [];
  try {
    const v = JSON.parse(readFileSync(p, 'utf8')) as unknown;
    return Array.isArray(v) ? (v as Report[]) : [];
  } catch {
    return [];
  }
}

function findingsFor(flow: Flow, runId: string, report: Report[], code: number, stderr: string): FindingV1[] {
  const out: FindingV1[] = [];
  let n = 0;
  const add = (f: Omit<FindingV1, 'schema' | 'id' | 'run_id' | 'mode' | 'evidence_refs'>) =>
    out.push({ schema: 'finding.v1', id: `${flow.id}-${n++}`, run_id: runId, mode: 'api', evidence_refs: [], ...f });
  for (const file of report) {
    for (const [idx, e] of (file.entries ?? []).entries()) {
      const step = e.index === undefined ? idx : Math.max(0, e.index - 1);
      const call = e.calls?.[e.calls.length - 1];
      const endpoint = call?.request ? `${call.request.method ?? ''} ${new URL(call.request.url ?? 'http://x', 'http://x').pathname}`.trim() : undefined;
      const status = call?.response?.status;
      for (const a of (e.asserts ?? []).filter((x) => x.success === false)) {
        const serverError = status !== undefined && status >= 500;
        add({
          kind: serverError ? 'server-error' : 'assertion-failed',
          severity: serverError ? 'major' : 'minor',
          title: `${flow.id} step ${step + 1}${endpoint ? ` (${endpoint})` : ''} failed${status ? ` with status ${status}` : ''}`,
          ...(a.message ? { detail: a.message } : {}),
          fingerprint: `api:${flow.id}:${step}:${serverError ? 'server-error' : 'assertion-failed'}`,
          location: { test_id: flow.id, step, ...(endpoint ? { endpoint } : {}) },
        });
      }
    }
  }
  if (out.length === 0 && code !== 0) {
    add({
      kind: 'run-error',
      severity: 'major',
      title: `${flow.id} could not run: hurl exited with code ${code}`,
      detail: stderr.trim().slice(0, 2000),
      fingerprint: `api:${flow.id}:run-error`,
      location: { test_id: flow.id },
    });
  }
  return out;
}

export interface HurlOptions {
  cwd: string;
  baseUrl: string;
  model: ModelClient;
  runId: string;
  /** Compile and export only; do not run hurl. */
  compileOnly?: boolean;
  env?: NodeJS.ProcessEnv;
  /** Extra Hurl variables, such as `token`. They reach hurl but are never written to disk. */
  variables?: Record<string, string>;
}

/** Compiles each flow, runs it with `hurl --test --report-json`, writes findings and the masked cURL export. */
export async function runFlows(flows: Flow[], opts: HurlOptions): Promise<FlowResult[]> {
  const dir = join(opts.cwd, API_DIR, opts.runId);
  mkdirSync(dir, { recursive: true });
  const bin = opts.compileOnly ? '' : resolveTool('hurl', opts.env ?? process.env);
  const results: FlowResult[] = [];
  for (const flow of flows) {
    const hurl = await compileFlow(flow, opts.model);
    const hurlPath = join(dir, `${flow.id}.hurl`);
    const curlPath = join(dir, `${flow.id}.curl.sh`);
    writeFileSync(hurlPath, maskSecrets(hurl));
    writeFileSync(curlPath, toCurl(hurl).map((s) => `# step ${s.step + 1}\n${s.line}\n`).join('\n'));
    let findings: FindingV1[] = [];
    let passed = true;
    if (!opts.compileOnly) {
      const reportDir = join(dir, `${flow.id}.report`);
      const args = ['--test', '--report-json', reportDir, '--variable', `base_url=${opts.baseUrl}`];
      for (const [k, v] of Object.entries(opts.variables ?? {})) args.push('--variable', `${k}=${v}`);
      args.push(hurlPath);
      const r = await runTool(bin, args, { cwd: opts.cwd, ...(opts.env ? { env: opts.env } : {}) });
      findings = findingsFor(flow, opts.runId, readReport(reportDir), r.timedOut ? -1 : r.code, redactText(r.stderr));
      passed = r.code === 0 && findings.length === 0;
      if (findings.length) writeFindings(opts.cwd, findings);
    }
    results.push({ flow: flow.id, passed, findings, hurlPath, curlPath });
  }
  return results;
}
