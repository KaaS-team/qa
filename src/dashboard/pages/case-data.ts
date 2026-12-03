/**
 * What the case pages read and write, kept apart from the markup: per-case history, the flaky flag,
 * the compiled spec, the goal paragraph of a test file, and the plain-English draft a person writes
 * on the New test page, turned into the `*.qa.md` file the compiler reads.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RunV1, TestV1 } from '../../contracts/index.ts';
import { readKnowledge, setWorkspace } from '../../mcp/workspace.ts';
import { parseQaMarkdown } from '../../runner/markdown.ts';
import { DEFAULT_SPEC_DIR, renderSpec, STATE_DIR } from '../../runner/run.ts';
import { compileSpec, specFileName } from '../../runner/spec.ts';
import type { Recording } from '../../runner/types.ts';
import type { Store } from '../data.ts';

export const TEST_DIR = 'qa';
export const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

/** One finished result of one case in one run. Runs come newest first. */
export interface CaseResult {
  run: RunV1;
  status: RunV1['cases'][number]['status'];
  duration_ms?: number;
}

export interface CaseView {
  id: string;
  title: string;
  flow: string;
  feature: string;
  source: string;
  test?: TestV1;
  /** Every result, newest first, including queued and running ones. */
  results: CaseResult[];
  /** Finished results only (passed, failed, error), newest first. */
  finished: CaseResult[];
  passed: number;
  last?: CaseResult;
  /** A run that has this case queued or running right now. */
  active?: CaseResult;
  quarantined: boolean;
  /** Passed and failed both show in the last ten finished results. */
  flips: boolean;
  flaky: boolean;
  avg_ms?: number;
}

const FINISHED = new Set(['passed', 'failed', 'error']);

/** Feature names from the knowledge graph, keyed by feature id. A flow with no feature keeps its id. */
export function featureNames(store: Store): Map<string, string> {
  setWorkspace(store.root);
  const names = new Map<string, string>();
  try {
    for (const f of readKnowledge()?.features ?? []) names.set(f.id, f.name);
  } catch {
    // No knowledge graph: features read as their flow ids.
  }
  return names;
}

export function caseViews(store: Store): CaseView[] {
  const tests = store.tests();
  const runs = store.runs();
  const names = featureNames(store);
  const ids = new Set([...tests.map((t) => t.id), ...runs.flatMap((r) => r.cases.map((c) => c.test_id))]);
  return [...ids].sort().map((id) => caseView(store, id, tests, runs, names));
}

export function caseView(store: Store, id: string, tests = store.tests(), runs = store.runs(), names = featureNames(store)): CaseView {
  const test = tests.find((t) => t.id === id);
  const results: CaseResult[] = runs.flatMap((run) =>
    run.cases.filter((c) => c.test_id === id).map((c) => ({ run, status: c.status, ...(c.duration_ms !== undefined ? { duration_ms: c.duration_ms } : {}) })),
  );
  const finished = results.filter((r) => FINISHED.has(r.status));
  const recent = finished.slice(0, 10);
  const flips = recent.some((r) => r.status === 'passed') && recent.some((r) => r.status !== 'passed');
  const quarantined = store.quarantined(id);
  const durations = finished.map((r) => r.duration_ms).filter((d): d is number => typeof d === 'number');
  const flow = test?.flow ?? '';
  return {
    id,
    title: test?.title ?? id,
    flow,
    feature: flow ? (names.get(flow) ?? flow) : '',
    source: test?.source ?? '',
    test,
    results,
    finished,
    passed: finished.filter((r) => r.status === 'passed').length,
    last: finished[0],
    active: results.find((r) => r.status === 'queued' || r.status === 'running'),
    quarantined,
    flips,
    flaky: quarantined || flips,
    avg_ms: durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : undefined,
  };
}

/** The status a person filters by: the last finished result, or running, or never run. */
export function listStatus(c: CaseView): 'passed' | 'failed' | 'running' | 'never' {
  if (c.active && !c.last) return 'running';
  if (!c.last) return 'never';
  return c.last.status === 'passed' ? 'passed' : 'failed';
}

export interface CaseFilters {
  q: string;
  status: '' | 'passed' | 'failed' | 'running' | 'never';
  feature: string;
  flaky: boolean;
}

export function readFilters(q: URLSearchParams): CaseFilters {
  const status = q.get('status') ?? '';
  return {
    q: (q.get('q') ?? '').trim().slice(0, 200),
    status: (['passed', 'failed', 'running', 'never'] as const).find((s) => s === status) ?? '',
    feature: (q.get('feature') ?? '').slice(0, 120),
    flaky: q.get('flaky') === '1',
  };
}

export function applyFilters(cases: CaseView[], f: CaseFilters): CaseView[] {
  const words = f.q.toLowerCase().split(/\s+/).filter(Boolean);
  return cases.filter((c) => {
    if (f.status && listStatus(c) !== f.status) return false;
    if (f.feature && c.flow !== f.feature) return false;
    if (f.flaky && !c.flaky) return false;
    if (words.length) {
      const hay = [c.id, c.title, c.feature, c.flow, ...(c.test?.tags ?? []), ...(c.test?.steps.map((s) => s.text) ?? [])].join(' ').toLowerCase();
      if (!words.every((w) => hay.includes(w))) return false;
    }
    return true;
  });
}

/** The spec for a case: the file in qa/specs when it exists, else one compiled from the last passing recording. */
export function caseSpec(root: string, id: string): { code: string; path: string; written: boolean } | undefined {
  if (!ID_PATTERN.test(id)) return undefined;
  const path = join(DEFAULT_SPEC_DIR, specFileName(id));
  const file = join(root, path);
  if (existsSync(file)) {
    try {
      return { code: readFileSync(file, 'utf8'), path, written: true };
    } catch {
      return undefined;
    }
  }
  const rec = join(root, STATE_DIR, 'recordings', `${id}.json`);
  if (!existsSync(rec)) return undefined;
  try {
    const recording = JSON.parse(readFileSync(rec, 'utf8')) as Recording;
    // With the test file present the preview is what `kaas-qa compile` would write, data and email steps included.
    const source = join(root, recording.source);
    const code = existsSync(source) ? renderSpec(root, parseQaMarkdown(readFileSync(source, 'utf8'), recording.source), recording) : compileSpec(recording);
    return { code, path, written: false };
  } catch {
    return undefined;
  }
}

/** The paragraph between the title and the first section of a test file: its goal. */
export function readGoal(root: string, source: string): string {
  if (!source) return '';
  try {
    const text = readFileSync(join(root, source), 'utf8').replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n?/, '');
    const after = text.split(/^#\s+.+$/m)[1] ?? '';
    return (after.split(/^##\s/m)[0] ?? '').trim().replace(/\s+/g, ' ');
  } catch {
    return '';
  }
}

/** What a person types on the New test page. */
export interface Draft {
  title: string;
  id: string;
  goal: string;
  feature: string;
  tags: string;
  preconditions: string;
  steps: string;
  expectations: string;
}

export const DRAFT_FIELDS = ['title', 'id', 'goal', 'feature', 'tags', 'preconditions', 'steps', 'expectations'] as const;
const LIMITS: Record<keyof Draft, number> = { title: 200, id: 80, goal: 2000, feature: 80, tags: 200, preconditions: 4000, steps: 8000, expectations: 4000 };

export const emptyDraft = (): Draft => ({ title: '', id: '', goal: '', feature: '', tags: '', preconditions: '', steps: '', expectations: '' });

export function readDraft(form: URLSearchParams): Draft {
  const d = emptyDraft();
  for (const k of DRAFT_FIELDS) d[k] = (form.get(k) ?? '').replace(/\r\n/g, '\n').slice(0, LIMITS[k]);
  return d;
}

/** "A shopper pays by card" becomes "a-shopper-pays-by-card". */
export function slug(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
}

/** One list item per non-empty line, with any bullet or number the person typed taken off. */
export const lines = (s: string): string[] =>
  s
    .split('\n')
    .map((l) => l.replace(/^\s*(?:[-*]|\d+[.)])\s+/, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

export const draftId = (d: Draft): string => (d.id.trim() ? d.id.trim().toLowerCase() : slug(d.title));
export const draftFlow = (d: Draft): string => slug(d.feature) || draftId(d);

/** The markdown test the compiler reads, in the same shape as the files under qa/. */
export function composeMarkdown(d: Draft): string {
  const id = draftId(d);
  const tags = d.tags
    .split(',')
    .map((t) => slug(t))
    .filter(Boolean);
  const front = ['---', `id: ${id}`, `flow: ${draftFlow(d)}`, ...(tags.length ? [`tags: ${tags.join(', ')}`] : []), '---'];
  const pre = lines(d.preconditions);
  const out = [...front, `# ${oneLine(d.title)}`, ''];
  if (oneLine(d.goal)) out.push(oneLine(d.goal), '');
  if (pre.length) out.push('## Preconditions', '', ...pre.map((p) => `- ${p}`), '');
  out.push('## Steps', '', ...lines(d.steps).map((s, i) => `${i + 1}. ${s}`), '');
  out.push('## Expectations', '', ...lines(d.expectations).map((e) => `- ${e}`), '');
  return out.join('\n');
}

export type DraftErrors = Partial<Record<keyof Draft, string>>;

/** Checks a draft the way the compiler will, plus the repo: a new id must not take an existing file. */
export function checkDraft(d: Draft, root: string, taken: Set<string>): DraftErrors {
  const e: DraftErrors = {};
  const id = draftId(d);
  if (!oneLine(d.title)) e.title = 'Give the test a title.';
  if (!id) e.id = e.title ? undefined : 'Use letters or numbers in the title, or set an id.';
  else if (!ID_PATTERN.test(id)) e.id = 'Use lowercase letters, numbers and dashes, starting with a letter or number.';
  else if (id === 'new') e.id = 'The id new is taken by the New test page. Pick another id.';
  else if (taken.has(id) || existsSync(join(root, TEST_DIR, `${id}.qa.md`))) e.id = `A test called ${id} already exists. Pick another id.`;
  if (lines(d.steps).length === 0) e.steps = 'Write at least one step, one per line.';
  if (lines(d.expectations).length === 0) e.expectations = 'Write at least one thing to check, one per line.';
  if (Object.keys(e).filter((k) => e[k as keyof Draft]).length === 0) {
    try {
      parseQaMarkdown(composeMarkdown(d), `${TEST_DIR}/${id}.qa.md`);
    } catch {
      e.steps = 'The compiler could not read this test. Check the steps and expectations.';
    }
  }
  for (const k of Object.keys(e) as (keyof Draft)[]) if (!e[k]) delete e[k];
  return e;
}
