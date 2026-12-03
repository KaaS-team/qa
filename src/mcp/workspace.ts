/**
 * The workspace the MCP tools read and write: the project folder that holds `.kaas-qa/`.
 * Tools never take a path from the caller, so a remote client cannot reach outside it.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { validate, type EvidenceV1, type KnowledgeV1, type RunV1 } from '../contracts/index.ts';
import { STATE_DIR } from '../runner/run.ts';
import { str, ToolInputError } from './types.ts';

let root = process.cwd();
export const setWorkspace = (dir: string): void => {
  root = dir;
};
export const workspace = (): string => root;

const state = (...p: string[]) => join(root, STATE_DIR, ...p);
const SAFE_ID = /^[A-Za-z0-9._-]{1,120}$/;

export function safeId(id: string, what: string): string {
  if (!SAFE_ID.test(id) || id.includes('..')) throw new ToolInputError(`${what} is not a valid id.`);
  return id;
}

/** A git ref a caller may name: no leading dash, so it can never read as an option. */
const REF = /^[A-Za-z0-9_.][A-Za-z0-9_./~^@{}-]{0,199}$/;

export function gitRef(input: Record<string, unknown>, key: string, required: boolean): string | undefined {
  const v = str(input, key, required);
  if (!v) return undefined;
  if (!REF.test(v) || v.includes('..')) throw new ToolInputError(`${key} is not a valid git ref.`);
  return v;
}

function readJson<T>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  renameSync(tmp, path);
}

export function listRuns(): RunV1[] {
  const dir = state('runs');
  if (!existsSync(dir)) return [];
  const runs: RunV1[] = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.json') && !n.endsWith('.tmp'))) {
    const v = readJson<unknown>(join(dir, f), null);
    if (v && validate('run.v1', v).length === 0) runs.push(v as RunV1);
  }
  return runs.sort((a, b) => b.started_at.localeCompare(a.started_at) || b.id.localeCompare(a.id));
}

export const getRun = (id: string): RunV1 | undefined => listRuns().find((r) => r.id === id);

export function saveRun(run: RunV1): void {
  const errors = validate('run.v1', run);
  if (errors.length) throw new Error(`Run record is invalid: ${errors.join('; ')}`);
  writeJson(state('runs', `${safeId(run.id, 'run id')}.json`), run);
}

export const runMessagesPath = (id: string) => state('runs', `${safeId(id, 'run id')}.messages.json`);
export const readRunMessages = (id: string): Record<string, string> => readJson(runMessagesPath(id), {});

/** Evidence for one case: `.kaas-qa/evidence/<run>/<test>.json`, then the case's own evidence_ref. */
export function readEvidence(runId: string, testId: string): EvidenceV1 | undefined {
  const direct = state('evidence', safeId(runId, 'run id'), `${safeId(testId, 'test id')}.json`);
  const run = getRun(runId);
  const ref = run?.cases.find((c) => c.test_id === testId)?.evidence_ref;
  const candidates = [direct];
  if (ref && !ref.startsWith('/') && !ref.split('/').includes('..')) candidates.push(join(root, ref));
  for (const p of candidates) {
    const v = readJson<unknown>(p, null);
    if (v && validate('evidence.v1', v).length === 0) return v as EvidenceV1;
  }
  return undefined;
}

export function readKnowledge(): KnowledgeV1 | undefined {
  const dir = state('knowledge');
  if (!existsSync(dir)) return undefined;
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
    const v = readJson<unknown>(join(dir, f), null);
    if (v && validate('knowledge.v1', v).length === 0) return v as KnowledgeV1;
  }
  return undefined;
}

/** Small named collections the MCP tools own: issues, rules, plans, labels. Append and update only. */
export type Collection = 'issues' | 'rules' | 'plans' | 'labels';
export const readCollection = <T>(name: Collection): T[] => readJson<T[]>(state(`${name}.json`), []);
export const writeCollection = (name: Collection, items: unknown[]): void => writeJson(state(`${name}.json`), items);

export function nextId(prefix: string, items: { id: string }[]): string {
  let n = items.length + 1;
  while (items.some((i) => i.id === `${prefix}-${n}`)) n++;
  return `${prefix}-${n}`;
}
