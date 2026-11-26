/** API tests from an OpenAPI 3 document (JSON): a happy path and response schema check per operation, plus a bad-body case. */
import { Ajv } from 'ajv';
import type { Finding } from './findings.ts';

type Json = Record<string, unknown>;
const METHODS = ['get', 'put', 'post', 'delete', 'patch', 'head', 'options'] as const;

export interface ApiCase {
  id: string;
  operation: string;
  kind: 'happy' | 'bad-body';
  method: string;
  /** Path with parameters filled in, plus the query string. */
  url: string;
  headers: Record<string, string>;
  body?: unknown;
  /** Status codes that count as a pass. */
  expectStatus: number[];
  /** JSON Schema for the response body, with components attached so $refs resolve. */
  responseSchema?: Json;
}

function asObj(v: unknown): Json {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {};
}

function deref(doc: Json, node: unknown, depth = 0): Json {
  const n = asObj(node);
  const ref = n['$ref'];
  if (typeof ref !== 'string') return n;
  if (depth > 20 || !ref.startsWith('#/')) throw new Error(`unsupported $ref ${ref}`);
  let cur: unknown = doc;
  for (const part of ref.slice(2).split('/')) cur = asObj(cur)[part.replace(/~1/g, '/').replace(/~0/g, '~')];
  return deref(doc, cur, depth + 1);
}

/** A value that satisfies the schema: example, default, enum, then by type. */
export function sampleFor(doc: Json, schemaIn: unknown, depth = 0): unknown {
  const s = deref(doc, schemaIn);
  if (depth > 8) return null;
  if ('example' in s) return s['example'];
  if ('default' in s) return s['default'];
  if (Array.isArray(s['enum'])) return s['enum'][0];
  if ('const' in s) return s['const'];
  const all = s['allOf'];
  if (Array.isArray(all)) return Object.assign({}, ...all.map((p) => asObj(sampleFor(doc, p, depth + 1))));
  const one = s['oneOf'] ?? s['anyOf'];
  if (Array.isArray(one) && one.length) return sampleFor(doc, one[0], depth + 1);
  const type = Array.isArray(s['type']) ? s['type'].find((t) => t !== 'null') : s['type'];
  switch (type) {
    case 'string': {
      const fmt = s['format'];
      if (fmt === 'date-time') return '2026-01-01T00:00:00Z';
      if (fmt === 'date') return '2026-01-01';
      if (fmt === 'email') return 'qa@example.com';
      if (fmt === 'uuid') return '00000000-0000-4000-8000-000000000000';
      if (fmt === 'uri') return 'https://example.com';
      const min = typeof s['minLength'] === 'number' ? s['minLength'] : 1;
      return 'a'.repeat(Math.max(1, min));
    }
    case 'integer':
    case 'number':
      return typeof s['minimum'] === 'number' ? s['minimum'] : 1;
    case 'boolean':
      return true;
    case 'array':
      return [sampleFor(doc, s['items'], depth + 1)];
    default: {
      const props = asObj(s['properties']);
      const required = new Set(Array.isArray(s['required']) ? (s['required'] as string[]) : []);
      const out: Json = {};
      for (const [k, v] of Object.entries(props)) if (required.has(k)) out[k] = sampleFor(doc, v, depth + 1);
      return out;
    }
  }
}

function baseUrlPath(doc: Json): string {
  const first = asObj(Array.isArray(doc['servers']) ? doc['servers'][0] : undefined);
  const u = typeof first['url'] === 'string' ? first['url'] : '';
  return u.startsWith('/') ? u.replace(/\/$/, '') : '';
}

export function generateApiCases(docIn: unknown): ApiCase[] {
  const doc = asObj(docIn);
  if (typeof doc['openapi'] !== 'string' || !doc['openapi'].startsWith('3.')) throw new Error('only OpenAPI 3.x documents are supported');
  const prefix = baseUrlPath(doc);
  const cases: ApiCase[] = [];
  for (const [path, itemRaw] of Object.entries(asObj(doc['paths']))) {
    const item = deref(doc, itemRaw);
    for (const method of METHODS) {
      const op = item[method];
      if (!op) continue;
      const o = asObj(op);
      const operation = typeof o['operationId'] === 'string' ? o['operationId'] : `${method.toUpperCase()} ${path}`;
      const params = [...(Array.isArray(item['parameters']) ? item['parameters'] : []), ...(Array.isArray(o['parameters']) ? o['parameters'] : [])].map((p) => deref(doc, p));
      let url = path;
      const query: string[] = [];
      const headers: Record<string, string> = {};
      for (const p of params) {
        const name = String(p['name']);
        const where = p['in'];
        const value = String('example' in p ? p['example'] : sampleFor(doc, p['schema']));
        if (where === 'path') url = url.replace(`{${name}}`, encodeURIComponent(value));
        else if (where === 'query' && p['required'] === true) query.push(`${encodeURIComponent(name)}=${encodeURIComponent(value)}`);
        else if (where === 'header' && p['required'] === true) headers[name] = value;
      }
      url = prefix + url + (query.length ? `?${query.join('&')}` : '');
      const responses = asObj(o['responses']);
      const ok = Object.keys(responses).filter((c) => /^2\d\d$/.test(c)).sort();
      const code = ok[0];
      const resp = code ? deref(doc, responses[code]) : {};
      const jsonSchema = asObj(asObj(asObj(resp['content'])['application/json'])['schema']);
      const hasSchema = Object.keys(jsonSchema).length > 0;
      const reqBody = deref(doc, o['requestBody']);
      const bodySchema = asObj(asObj(asObj(reqBody['content'])['application/json'])['schema']);
      const hasBody = Object.keys(bodySchema).length > 0;
      const base = { operation, method: method.toUpperCase(), url, headers: hasBody ? { ...headers, 'content-type': 'application/json' } : headers };
      cases.push({
        ...base,
        id: `${operation}#happy`,
        kind: 'happy',
        ...(hasBody ? { body: sampleFor(doc, bodySchema) } : {}),
        expectStatus: ok.length ? ok.map(Number) : [200],
        ...(hasSchema ? { responseSchema: { ...jsonSchema, components: doc['components'] ?? {} } } : {}),
      });
      if (hasBody && bodySchema['type'] !== undefined) {
        // Wrong shape on purpose: a string where an object is expected, an object otherwise.
        const bad = bodySchema['type'] === 'object' ? 'not-an-object' : { not: 'valid' };
        cases.push({ ...base, id: `${operation}#bad-body`, kind: 'bad-body', body: bad, expectStatus: [400, 415, 422] });
      }
    }
  }
  return cases;
}

export interface ApiResult {
  id: string;
  ok: boolean;
  status?: number;
  problems: string[];
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ status: number; text(): Promise<string> }>;

export async function runApiCases(cases: ApiCase[], baseUrl: string, fetchFn: FetchLike = fetch as unknown as FetchLike): Promise<ApiResult[]> {
  const ajv = new Ajv({ strict: false, validateFormats: false, allErrors: true });
  const out: ApiResult[] = [];
  for (const c of cases) {
    const problems: string[] = [];
    let status: number | undefined;
    try {
      const res = await fetchFn(new URL(c.url, baseUrl).href, {
        method: c.method,
        headers: c.headers,
        ...(c.body !== undefined ? { body: JSON.stringify(c.body) } : {}),
      });
      status = res.status;
      if (!c.expectStatus.includes(res.status)) problems.push(`expected status ${c.expectStatus.join(' or ')}, got ${res.status}`);
      else if (c.responseSchema && c.kind === 'happy') {
        const text = await res.text();
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          problems.push('response body is not JSON');
        }
        if (parsed !== undefined) {
          const validate = ajv.compile(c.responseSchema);
          if (!validate(parsed)) for (const e of validate.errors ?? []) problems.push(`response ${e.instancePath || '/'} ${e.message ?? 'is invalid'}`);
        }
      }
    } catch (e) {
      problems.push(`request failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    out.push({ id: c.id, ok: problems.length === 0, ...(status !== undefined ? { status } : {}), problems });
  }
  return out;
}

export function apiFindings(results: ApiResult[]): Finding[] {
  return results.filter((r) => !r.ok).map((r) => ({ kind: 'api' as const, flow: r.id.split('#')[0] ?? r.id, testId: r.id, blocking: true, message: `${r.id}: ${r.problems.join('; ')}` }));
}
