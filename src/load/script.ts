/** Builds the k6 script: stages that ramp up, hold and ramp down, and thresholds for p95 latency and error rate. */
import { generateApiCases } from '../coverage/api.ts';

export interface LoadTarget {
  /** Path plus query, joined to the base URL. */
  path: string;
}

export interface LoadPlan {
  baseUrl: string;
  targets: LoadTarget[];
  vus: number;
  durationSeconds: number;
  p95Ms: number;
  errorRate: number;
}

/** Read-only operations of an OpenAPI 3 document. Load never sends a body, so it never mutates data. */
export function targetsFromSpec(doc: unknown): LoadTarget[] {
  const seen = new Set<string>();
  const out: LoadTarget[] = [];
  for (const c of generateApiCases(doc)) {
    if (c.kind !== 'happy' || c.method !== 'GET' || seen.has(c.url)) continue;
    seen.add(c.url);
    out.push({ path: c.url });
  }
  return out;
}

/** Paths a plain-English flow visits: every `/path` in its Steps section, else the home page. */
export function targetsFromFlow(markdown: string): LoadTarget[] {
  const steps = /^##\s+Steps\s*$([\s\S]*?)(?=^##\s|$(?![\s\S]))/m.exec(markdown)?.[1] ?? '';
  const seen = new Set<string>();
  for (const m of steps.matchAll(/(?:^|[\s("'`])((?:GET\s+)?)(\/[A-Za-z0-9._~\-/%?=&]*)/g)) seen.add(m[2]!);
  return seen.size ? [...seen].map((path) => ({ path })) : [{ path: '/' }];
}

export function stagesFor(vus: number, seconds: number): Array<{ duration: string; target: number }> {
  const up = Math.max(1, Math.round(seconds * 0.2));
  const down = Math.max(1, Math.round(seconds * 0.2));
  const hold = Math.max(1, seconds - up - down);
  return [
    { duration: `${up}s`, target: vus },
    { duration: `${hold}s`, target: vus },
    { duration: `${down}s`, target: 0 },
  ];
}

export function thresholdsFor(p95Ms: number, errorRate: number): Record<string, string[]> {
  return { http_req_duration: [`p(95)<${p95Ms}`], http_req_failed: [`rate<${errorRate}`] };
}

export function buildScript(plan: LoadPlan): string {
  const options = { stages: stagesFor(plan.vus, plan.durationSeconds), thresholds: thresholdsFor(plan.p95Ms, plan.errorRate) };
  return `import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = ${JSON.stringify(options, null, 2)};

const BASE = ${JSON.stringify(plan.baseUrl.replace(/\/$/, ''))};
const PATHS = ${JSON.stringify(plan.targets.map((t) => t.path))};

export default function () {
  for (const p of PATHS) {
    const res = http.get(BASE + p);
    check(res, { 'status is not an error': (r) => r.status < 400 });
  }
  sleep(1);
}
`;
}
