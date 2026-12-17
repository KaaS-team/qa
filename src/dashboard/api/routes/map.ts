/**
 * GET /api/v1/map: the knowledge graph as an app map, with coverage per page and per flow.
 *
 * A test covers a flow when its `flow` names the feature by id or by name, the same match src/coverage/risk.ts uses,
 * and it covers every page of that flow. A test whose flow names a route id directly covers that page. Each test
 * carries the status of its latest case across recorded runs. Logins list the persona only, never the secret ref.
 */
import type { KnowledgeV1, RunV1, TestV1 } from '../../../contracts/index.ts';
import { readKnowledge, setWorkspace } from '../../../mcp/workspace.ts';
import type { ApiRoute } from '../types.ts';

export type TestStatus = 'passed' | 'failed' | 'error' | 'skipped' | 'queued' | 'running' | 'not-run';
/** untested: no test. failing: a test failed or errored last time. passing: every run test passed. unrun: tests, none run. */
export type Coverage = 'untested' | 'failing' | 'passing' | 'unrun';

export interface MapTest {
  id: string;
  title: string;
  flow: string;
  status: TestStatus;
  run_id?: string;
}

export interface MapPage {
  id: string;
  path: string;
  title: string;
  requires_login: boolean;
  /** Personas whose login form is on this page. */
  logins: string[];
  flows: string[];
  tests: MapTest[];
  coverage: Coverage;
}

export interface MapFlow {
  id: string;
  name: string;
  pages: string[];
  tests: MapTest[];
  coverage: Coverage;
}

export interface AppMap {
  app: string;
  generated_at: string;
  summary: { pages: number; pages_covered: number; flows: number; flows_covered: number; tests: number; tests_unmapped: number };
  pages: MapPage[];
  flows: MapFlow[];
  edges: { from: string; to: string; action: string }[];
  /** Tests whose flow matches no feature and no page, so the map cannot place them. */
  unmapped: MapTest[];
}

/** The latest case status of each test, newest run first. */
function latestStatus(runs: RunV1[]): Map<string, { status: TestStatus; run_id: string }> {
  const out = new Map<string, { status: TestStatus; run_id: string }>();
  const newest = [...runs].sort((a, b) => b.started_at.localeCompare(a.started_at) || b.id.localeCompare(a.id));
  for (const run of newest) for (const c of run.cases) if (!out.has(c.test_id)) out.set(c.test_id, { status: c.status, run_id: run.id });
  return out;
}

export function coverageOf(tests: MapTest[]): Coverage {
  if (tests.length === 0) return 'untested';
  if (tests.some((t) => t.status === 'failed' || t.status === 'error')) return 'failing';
  if (tests.some((t) => t.status === 'passed')) return 'passing';
  return 'unrun';
}

const covered = (c: Coverage): boolean => c !== 'untested';

/** Pure over its inputs, so the web test and the route share one model. */
export function buildMap(knowledge: KnowledgeV1, tests: TestV1[], runs: RunV1[]): AppMap {
  const status = latestStatus(runs);
  const mapTests: MapTest[] = tests
    .map((t) => {
      const s = status.get(t.id);
      return { id: t.id, title: t.title, flow: t.flow, status: s?.status ?? 'not-run', ...(s ? { run_id: s.run_id } : {}) };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
  const routeIds = new Set(knowledge.routes.map((r) => r.id));
  const byKey = (key: string) => mapTests.filter((t) => t.flow.toLowerCase() === key);

  const flows: MapFlow[] = knowledge.features.map((f) => {
    const keys = new Set([f.id.toLowerCase(), f.name.toLowerCase()]);
    const ts = mapTests.filter((t) => keys.has(t.flow.toLowerCase()));
    return { id: f.id, name: f.name, pages: f.routes.filter((r) => routeIds.has(r)), tests: ts, coverage: coverageOf(ts) };
  });

  const placed = new Set<string>();
  const pages: MapPage[] = knowledge.routes.map((r) => {
    const own = flows.filter((f) => f.pages.includes(r.id));
    const seen = new Map<string, MapTest>();
    for (const t of [...own.flatMap((f) => f.tests), ...byKey(r.id.toLowerCase())]) seen.set(t.id, t);
    const ts = [...seen.values()].sort((a, b) => a.id.localeCompare(b.id));
    ts.forEach((t) => placed.add(t.id));
    return {
      id: r.id,
      path: r.path,
      title: r.title ?? r.path,
      requires_login: r.requires_login === true,
      logins: knowledge.logins.filter((l) => l.route === r.id).map((l) => l.persona),
      flows: own.map((f) => f.id),
      tests: ts,
      coverage: coverageOf(ts),
    };
  });
  for (const f of flows) f.tests.forEach((t) => placed.add(t.id));
  const unmapped = mapTests.filter((t) => !placed.has(t.id));

  return {
    app: knowledge.app,
    generated_at: knowledge.generated_at,
    summary: {
      pages: pages.length,
      pages_covered: pages.filter((p) => covered(p.coverage)).length,
      flows: flows.length,
      flows_covered: flows.filter((f) => covered(f.coverage)).length,
      tests: mapTests.length,
      tests_unmapped: unmapped.length,
    },
    pages,
    flows,
    edges: knowledge.edges.filter((e) => routeIds.has(e.from) && routeIds.has(e.to)).map((e) => ({ from: e.from, to: e.to, action: e.action })),
    unmapped,
  };
}

const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/map',
  scope: 'run.read',
  handler({ store }) {
    setWorkspace(store.root);
    const knowledge = readKnowledge();
    return { body: { map: knowledge ? buildMap(knowledge, store.tests(), store.runs()) : null } };
  },
};
export default route;
