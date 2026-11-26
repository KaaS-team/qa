/** The `pr` job: read the diff and the saved results, build the verdict, optionally post it. */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { validate, type EvidenceV1, type KnowledgeV1, type RunV1, type SchemaName, type TestV1 } from '../contracts/index.ts';
import { postGithubCheck, postGitlabStatus } from './checks.ts';
import { changedFiles, resolveSha } from './diff.ts';
import { buildVerdict, type VerdictResult } from './verdict.ts';

export interface PrOptions {
  cwd: string;
  base: string;
  head: string;
  /** Preview URL the flows run against. */
  url: string;
  repo: string;
  number: number;
  testsDir?: string;
  knowledgePath?: string;
  /** A run.v1 file with results for the affected tests. */
  runPath?: string;
  evidenceDir?: string;
  outPath?: string;
  post?: 'github' | 'gitlab' | 'none';
  token?: string;
  gitlabProject?: string;
  apiUrl?: string;
  fetch?: typeof fetch;
}

function readJson(path: string, schema: SchemaName): unknown {
  const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
  const errors = validate(schema, value);
  if (errors.length) throw new Error(`${path} is not a valid ${schema}: ${errors.join('; ')}`);
  return value;
}

function jsonFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => join(dir, f));
}

export async function runPr(o: PrOptions): Promise<VerdictResult & { posted: boolean }> {
  if (!/^https?:\/\//.test(o.url)) throw new Error('--url must be an http or https preview URL.');
  const files = changedFiles(o.base, o.head, o.cwd);
  const root = (p: string) => resolve(o.cwd, p);
  const tests = jsonFiles(root(o.testsDir ?? 'qa/tests')).map((f) => readJson(f, 'test.v1') as TestV1);
  const knowledge = o.knowledgePath && existsSync(root(o.knowledgePath))
    ? (readJson(root(o.knowledgePath), 'knowledge.v1') as KnowledgeV1)
    : undefined;
  const run = o.runPath && existsSync(root(o.runPath)) ? (readJson(root(o.runPath), 'run.v1') as RunV1) : undefined;

  const evidence: Record<string, EvidenceV1> = {};
  const evidenceRefs: Record<string, string> = {};
  for (const f of jsonFiles(root(o.evidenceDir ?? 'evidence'))) {
    const ev = readJson(f, 'evidence.v1') as EvidenceV1;
    evidence[ev.test_id] = ev;
    evidenceRefs[ev.test_id] = relative(o.cwd, f);
  }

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

  const out = root(o.outPath ?? '.kaas/verdict.json');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(result.verdict, null, 2)}\n`);

  let posted = false;
  if (o.post === 'github') {
    if (!o.token) throw new Error('Posting a check run needs a token.');
    await postGithubCheck(result.verdict, { token: o.token, fetch: o.fetch, apiUrl: o.apiUrl });
    posted = true;
  } else if (o.post === 'gitlab') {
    if (!o.token || !o.gitlabProject) throw new Error('Posting a GitLab status needs a token and a project id.');
    await postGitlabStatus(result.verdict, { token: o.token, projectId: o.gitlabProject, fetch: o.fetch, apiUrl: o.apiUrl });
    posted = true;
  }
  return { ...result, posted };
}
