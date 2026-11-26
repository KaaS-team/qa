/**
 * The app map's data: the knowledge graph from exploration (Q3), joined with the tests on disk and
 * the test logins in setup. A feature is covered when a test's flow names it, the same rule the
 * coverage risk ranking uses.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { validate, type KnowledgeV1, type TestV1 } from '../../contracts/index.ts';
import { STATE_DIR } from '../../runner/run.ts';
import type { Store } from '../data.ts';

export interface MapFeature {
  id: string;
  name: string;
  routes: KnowledgeV1['routes'];
  tests: TestV1[];
  needsLogin: boolean;
  commits: number;
  risk: number;
}

export interface MapRoute {
  route: KnowledgeV1['routes'][number];
  features: string[];
  into: KnowledgeV1['edges'];
  out: KnowledgeV1['edges'];
}

export interface AppMap {
  knowledge?: KnowledgeV1;
  /** Set when a knowledge file exists but none of them is a valid knowledge.v1 graph. */
  error?: string;
  features: MapFeature[];
  routes: MapRoute[];
  /** Routes that no feature claims. */
  orphans: string[];
}

function readKnowledgeFile(root: string): { knowledge?: KnowledgeV1; error?: string } {
  const dir = join(root, STATE_DIR, 'knowledge');
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return {};
  const files = readdirSync(dir).filter((n) => n.endsWith('.json')).sort();
  if (!files.length) return {};
  for (const f of files) {
    try {
      const v: unknown = JSON.parse(readFileSync(join(dir, f), 'utf8'));
      if (v && validate('knowledge.v1', v).length === 0) return { knowledge: v as KnowledgeV1 };
    } catch {
      // try the next file
    }
  }
  return { error: `The knowledge graph in ${STATE_DIR}/knowledge cannot be read. Run kaas-qa explore again to rebuild it.` };
}

export function readMap(store: Store): AppMap {
  const { knowledge, error } = readKnowledgeFile(store.root);
  if (!knowledge) return { error, features: [], routes: [], orphans: [] };
  const tests = store.tests();
  const risk = new Map(store.risk().map((r) => [r.feature, r]));
  const byRoute = new Map(knowledge.routes.map((r) => [r.id, r]));
  const features: MapFeature[] = knowledge.features.map((f) => {
    const keys = new Set([f.id.toLowerCase(), f.name.toLowerCase()]);
    const routes = f.routes.map((id) => byRoute.get(id)).filter((r): r is NonNullable<typeof r> => !!r);
    const r = risk.get(f.id);
    return {
      id: f.id,
      name: f.name,
      routes,
      tests: tests.filter((t) => keys.has(t.flow.toLowerCase())),
      needsLogin: routes.some((x) => x.requires_login),
      commits: r?.commits ?? 0,
      risk: r?.score ?? 0,
    };
  });
  const routes: MapRoute[] = knowledge.routes.map((route) => ({
    route,
    features: knowledge.features.filter((f) => f.routes.includes(route.id)).map((f) => f.name),
    into: knowledge.edges.filter((e) => e.to === route.id),
    out: knowledge.edges.filter((e) => e.from === route.id),
  }));
  return { knowledge, features, routes, orphans: routes.filter((r) => !r.features.length).map((r) => r.route.id) };
}
