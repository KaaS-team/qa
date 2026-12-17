/** The `pr` job: read the diff and the saved results, build the verdict, optionally post it. */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { validate, type EvidenceV1, type KnowledgeV1, type RunV1, type SchemaName, type TestV1 } from '../contracts/index.ts';
import type { Fetcher } from '../integrations/http.ts';
import { findTests, STATE_DIR } from '../runner/run.ts';
import { postChecklist, setRiskLabel } from '../github/index.ts';
import { checkTitle, postGithubCheck, postGitlabStatus } from './checks.ts';
import { changedFiles, resolveSha } from './diff.ts';
import { buildVerdict, type VerdictResult } from './verdict.ts';

export interface PrOptions extends InputOptions {
  base: string;
  head: string;
  /** Preview URL the flows run against. */
  url: string;
  repo: string;
  number: number;
  outPath?: string;
  post?: 'github' | 'gitlab' | 'none';
  token?: string;
  gitlabProject?: string;
  apiUrl?: string;
  fetch?: typeof fetch;
}

function readJson<T>(path: string, schema: SchemaName): T {
  const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
  const errors = validate(schema, value);
  if (errors.length) throw new Error(`${path} is not a valid ${schema}: ${errors.join('; ')}`);
  return value as T;
}

function readValid<T>(path: string, schema: SchemaName): T | undefined {
  try {
    return readJson<T>(path, schema);
  } catch {
    return undefined;
  }
}

function jsonFiles(dir: string, recursive = true): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive, encoding: 'utf8' })
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => join(dir, f));
}

/** A file the caller named: it must exist and be valid. */
function named<T>(cwd: string, path: string, schema: SchemaName): T {
  if (!existsSync(resolve(cwd, path))) throw new Error(`${path} does not exist.`);
  return readJson<T>(resolve(cwd, path), schema);
}

/** The `*.qa.md` tests under dir, as `init` writes them, plus any test.v1 JSON files there. */
function loadTests(cwd: string, dir: string): TestV1[] {
  if (!existsSync(resolve(cwd, dir))) return [];
  let plain: TestV1[] = [];
  try {
    plain = findTests([dir], cwd);
  } catch (e) {
    if ((e as Error).message !== 'No *.qa.md tests found.') throw e;
  }
  const json = jsonFiles(resolve(cwd, dir)).filter((f) => (JSON.parse(readFileSync(f, 'utf8')) as { schema?: unknown }).schema === 'test.v1');
  return [...plain, ...json.map((f) => readJson<TestV1>(f, 'test.v1'))];
}

function newestRun(cwd: string): RunV1 | undefined {
  return jsonFiles(join(cwd, STATE_DIR, 'runs'), false)
    .flatMap((f) => readValid<RunV1>(f, 'run.v1') ?? [])
    .sort((a, b) => b.started_at.localeCompare(a.started_at) || b.id.localeCompare(a.id))[0];
}

export interface InputOptions {
  cwd: string;
  /** Folder of tests. Defaults to qa. */
  testsDir?: string;
  /** A run.v1 file. Defaults to the newest run under .kaas-qa/runs/. */
  runPath?: string;
  /** A knowledge.v1 file. Defaults to the first valid one under .kaas-qa/knowledge/. */
  knowledgePath?: string;
  /** A folder of evidence.v1 files. Defaults to the files the run's cases point at. */
  evidenceDir?: string;
}

/** What a verdict is built from. `pr` and `verdict` both read it here, so they cannot disagree on where files are. */
export function loadInputs(o: InputOptions) {
  const root = resolve(o.cwd);
  const run = o.runPath ? named<RunV1>(root, o.runPath, 'run.v1') : newestRun(root);
  const knowledge = o.knowledgePath
    ? named<KnowledgeV1>(root, o.knowledgePath, 'knowledge.v1')
    : jsonFiles(join(root, STATE_DIR, 'knowledge'), false).flatMap((f) => readValid<KnowledgeV1>(f, 'knowledge.v1') ?? [])[0];

  const evidence: Record<string, EvidenceV1> = {};
  const evidenceRefs: Record<string, string> = {};
  if (o.evidenceDir) {
    for (const f of jsonFiles(resolve(root, o.evidenceDir))) {
      const ev = readJson<EvidenceV1>(f, 'evidence.v1');
      evidence[ev.test_id] = ev;
      evidenceRefs[ev.test_id] = relative(root, f);
    }
  } else {
    for (const c of run?.cases ?? []) {
      const file = c.evidence_ref ? resolve(root, c.evidence_ref) : undefined;
      if (!file?.startsWith(root + sep)) continue;
      const ev = readValid<EvidenceV1>(file, 'evidence.v1');
      if (ev) evidence[c.test_id] = ev;
    }
  }
  return { tests: loadTests(root, o.testsDir ?? 'qa'), run, knowledge, evidence, evidenceRefs };
}

export async function runPr(o: PrOptions): Promise<VerdictResult & { posted: boolean }> {
  if (!/^https?:\/\//.test(o.url)) throw new Error('--url must be an http or https preview URL.');
  const files = changedFiles(o.base, o.head, o.cwd);
  const { tests, run, knowledge, evidence, evidenceRefs } = loadInputs(o);

  const result = buildVerdict({
    pr: { repo: o.repo, number: o.number, head_sha: resolveSha(o.head, o.cwd), base_sha: resolveSha(o.base, o.cwd) },
    runId: run?.id ?? `pr-${o.number}-${resolveSha(o.head, o.cwd).slice(0, 7)}`,
    files,
    tests,
    knowledge,
    run,
    evidence,
    evidenceRefs,
  });

  const out = resolve(o.cwd, o.outPath ?? '.kaas/verdict.json');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(result.verdict, null, 2)}\n`);

  let posted = false;
  if (o.post === 'github') {
    if (!o.token) throw new Error('Posting a check run needs a token.');
    await postGithubCheck(result.verdict, { token: o.token, fetch: o.fetch, apiUrl: o.apiUrl });
    const target = { repo: o.repo, pr: o.number, token: o.token, apiUrl: o.apiUrl, fetcher: o.fetch ? (async (u, i) => o.fetch!(u, i)) as Fetcher : undefined };
    await postChecklist(result.checklist, target, { title: checkTitle(result.verdict), risk: result.verdict.risk });
    if (result.verdict.risk) await setRiskLabel(result.verdict.risk, target);
    posted = true;
  } else if (o.post === 'gitlab') {
    if (!o.token || !o.gitlabProject) throw new Error('Posting a GitLab status needs a token and a project id.');
    await postGitlabStatus(result.verdict, { token: o.token, projectId: o.gitlabProject, fetch: o.fetch, apiUrl: o.apiUrl });
    posted = true;
  }
  return { ...result, posted };
}
