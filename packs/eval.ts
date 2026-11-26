/**
 * Pack evals: scripted HTTP scenarios that prove a .qa.md test's intent against the fixture app.
 * They make no model calls. An eval names the test it covers, so a test cannot ship without one.
 */
import { applyData, resolveDataSet, totp, type TestDataConfig } from '../src/auth-data/index.ts';

export interface EvalStep {
  /** `"METHOD /path"`. Use `{{var}}` for saved values and `{{data.set.key}}` for pack data. */
  request?: string;
  body?: unknown;
  /** Name of a custom action from `RunOptions.actions`, for steps HTTP alone cannot express. */
  action?: string;
  args?: Record<string, unknown>;
  expect?: { status?: number; json?: unknown };
  /** Save response fields into variables: `{ "cart": "id" }` stores `json.id` as `cart`. */
  save?: Record<string, string>;
}
export interface EvalCase {
  id: string;
  /** The `id` of the .qa.md test this eval covers. */
  test: string;
  goal: string;
  steps: EvalStep[];
}

export interface ActionContext {
  baseUrl: string;
  vars: Record<string, string>;
  args: Record<string, unknown>;
}
export interface ActionResult {
  status: number;
  json: unknown;
}
export type Action = (ctx: ActionContext) => Promise<ActionResult>;

export interface RunOptions {
  baseUrl: string;
  data: TestDataConfig;
  env?: string;
  actions?: Record<string, Action>;
}

/** Subset match: every key in `want` must match in `got`. Arrays match by position and length. */
export function matches(want: unknown, got: unknown, path = 'json'): string[] {
  if (want !== null && typeof want === 'object' && !Array.isArray(want)) {
    if (got === null || typeof got !== 'object' || Array.isArray(got)) return [`${path}: expected an object`];
    return Object.entries(want).flatMap(([k, v]) => matches(v, (got as Record<string, unknown>)[k], `${path}.${k}`));
  }
  if (Array.isArray(want)) {
    if (!Array.isArray(got) || got.length !== want.length) return [`${path}: expected ${want.length} items`];
    return want.flatMap((v, i) => matches(v, got[i], `${path}[${i}]`));
  }
  return want === got ? [] : [`${path}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`];
}

const pick = (json: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), json);

/** `time` is fixed for a whole eval, so two codes made in one eval are the same code. */
function fill(text: string, opts: RunOptions, vars: Record<string, string>, time: number): string {
  const withCodes = text.replace(/\{\{\s*totp:data\.([\w-]+)\.([\w-]+)\s*\}\}/g, (_all, set: string, key: string) => {
    const seed = resolveDataSet(opts.data, set, opts.env)[key];
    if (seed === undefined) throw new Error(`Data set "${set}" has no key "${key}".`);
    return totp(seed, { time });
  });
  const withSaved = withCodes.replace(/\{\{\s*totp:(\w+)\s*\}\}/g, (_all, name: string) => {
    const seed = vars[name];
    if (seed === undefined) throw new Error(`Variable "${name}" was not saved by an earlier step.`);
    return totp(seed, { time });
  });
  return applyData(withSaved, opts.data, opts.env).replace(/\{\{\s*(\w+)\s*\}\}/g, (_all, name: string) => {
    const value = vars[name];
    if (value === undefined) throw new Error(`Variable "${name}" was not saved by an earlier step.`);
    return value;
  });
}

function fillDeep(value: unknown, opts: RunOptions, vars: Record<string, string>, time: number): unknown {
  if (typeof value === 'string') return fill(value, opts, vars, time);
  if (Array.isArray(value)) return value.map((v) => fillDeep(v, opts, vars, time));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillDeep(v, opts, vars, time)]));
  }
  return value;
}

/** Run one eval against a running fixture. Returns a list of failures, empty when it passes. */
export async function runEval(c: EvalCase, opts: RunOptions): Promise<string[]> {
  const vars: Record<string, string> = {};
  const time = Date.now();
  const failures: string[] = [];
  for (const [i, step] of c.steps.entries()) {
    const label = `${c.id} step ${i + 1}`;
    let result: ActionResult;
    try {
      if (step.action) {
        const action = opts.actions?.[step.action];
        if (!action) return [...failures, `${label}: unknown action "${step.action}"`];
        result = await action({ baseUrl: opts.baseUrl, vars, args: fillDeep(step.args ?? {}, opts, vars, time) as Record<string, unknown> });
      } else {
        const [method = 'GET', path = '/'] = (step.request ?? '').split(' ');
        const res = await fetch(opts.baseUrl + fill(path, opts, vars, time), {
          method,
          ...(method === 'GET' ? {} : { body: JSON.stringify(fillDeep(step.body ?? {}, opts, vars, time)) }),
        });
        result = { status: res.status, json: await res.json() };
      }
    } catch (e) {
      return [...failures, `${label}: ${(e as Error).message}`];
    }
    const wantStatus = step.expect?.status ?? 200;
    if (result.status !== wantStatus) failures.push(`${label}: status ${result.status}, expected ${wantStatus} (${JSON.stringify(result.json)})`);
    for (const miss of matches(step.expect?.json === undefined ? {} : fillDeep(step.expect.json, opts, vars, time), result.json)) failures.push(`${label}: ${miss}`);
    for (const [name, path] of Object.entries(step.save ?? {})) {
      const v = pick(result.json, path);
      if (v === undefined) failures.push(`${label}: cannot save "${name}", no field "${path}"`);
      else vars[name] = String(v);
    }
    if (failures.length > 0) return failures;
  }
  return failures;
}
