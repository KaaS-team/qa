/**
 * `kaas-qa verdict`: the verdict.v1 for the flows a local diff reaches, from the repo's `*.qa.md` tests and the latest
 * local run. Nothing is posted; `kaas-qa pr` is the CI twin that posts a check.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { validate, type EvidenceV1, type KnowledgeV1, type RunV1, type SchemaName } from '../../contracts/index.ts';
import { buildVerdict } from '../../pr/index.ts';
import type { VerdictResult } from '../../pr/verdict.ts';
import { changedFiles, resolveSha } from '../../pr/diff.ts';
import { findTests, STATE_DIR } from '../../runner/run.ts';

export interface VerdictOptions {
  cwd: string;
  base: string;
  head?: string;
  repo: string;
  number: number;
  /** Folder of `*.qa.md` tests. Defaults to qa. */
  testsDir?: string;
  /** A run.v1 file. Defaults to the newest run under .kaas-qa/runs/. */
  runPath?: string;
  /** A knowledge.v1 file. Defaults to the first valid one under .kaas-qa/knowledge/. */
  knowledgePath?: string;
  /** Where to write verdict.json. Absent means do not write. */
  outPath?: string;
}

function readValid<T>(path: string, schema: SchemaName): T | undefined {
  let v: unknown;
  try {
    v = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
  return validate(schema, v).length === 0 ? (v as T) : undefined;
}

function firstValid<T>(dir: string, schema: SchemaName, newestFirst: boolean): T | undefined {
  if (!existsSync(dir)) return undefined;
  const files = readdirSync(dir).filter((f) => f.endsWith('.json') && !f.endsWith('.messages.json')).sort();
  if (newestFirst) files.reverse();
  for (const f of files) {
    const v = readValid<T>(join(dir, f), schema);
    if (v) return v;
  }
  return undefined;
}

function load<T>(cwd: string, path: string, schema: SchemaName): T {
  const abs = resolve(cwd, path);
  if (!existsSync(abs)) throw new Error(`${path} does not exist.`);
  const v = readValid<T>(abs, schema);
  if (!v) throw new Error(`${path} is not a valid ${schema}.`);
  return v;
}

export function computeVerdict(o: VerdictOptions): VerdictResult {
  if (!/^[^/\s]+\/[^/\s]+$/.test(o.repo)) throw new Error('repo must be owner/name.');
  if (!Number.isInteger(o.number) || o.number < 1) throw new Error('number must be a pull request number.');
  const head = o.head ?? 'HEAD';
  const files = changedFiles(o.base, head, o.cwd);
  const testsDir = o.testsDir ?? 'qa';
  const tests = existsSync(resolve(o.cwd, testsDir)) ? findTestsOrNone(testsDir, o.cwd) : [];
  const run = o.runPath ? load<RunV1>(o.cwd, o.runPath, 'run.v1') : firstValid<RunV1>(join(o.cwd, STATE_DIR, 'runs'), 'run.v1', true);
  const knowledge = o.knowledgePath
    ? load<KnowledgeV1>(o.cwd, o.knowledgePath, 'knowledge.v1')
    : firstValid<KnowledgeV1>(join(o.cwd, STATE_DIR, 'knowledge'), 'knowledge.v1', false);

  const root = resolve(o.cwd);
  const evidence: Record<string, EvidenceV1> = {};
  for (const c of run?.cases ?? []) {
    if (!c.evidence_ref) continue;
    const abs = resolve(root, c.evidence_ref);
    if (!abs.startsWith(root + sep)) continue;
    const ev = existsSync(abs) ? readValid<EvidenceV1>(abs, 'evidence.v1') : undefined;
    if (ev) evidence[c.test_id] = ev;
  }

  const headSha = resolveSha(head, o.cwd);
  const result = buildVerdict({
    pr: { repo: o.repo, number: o.number, head_sha: headSha, base_sha: resolveSha(o.base, o.cwd) },
    runId: run?.id ?? `local-${headSha.slice(0, 7)}`,
    files,
    tests,
    knowledge,
    run,
    evidence,
  });
  const errors = validate('verdict.v1', result.verdict);
  if (errors.length > 0) throw new Error(`Internal error: verdict invalid: ${errors.join('; ')}`);
  if (o.outPath) {
    const out = resolve(o.cwd, o.outPath);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(result.verdict, null, 2)}\n`);
  }
  return result;
}

function findTestsOrNone(dir: string, cwd: string) {
  try {
    return findTests([dir], cwd);
  } catch (e) {
    if ((e as Error).message === 'No *.qa.md tests found.') return [];
    throw e;
  }
}
