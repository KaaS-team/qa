/** Maps changed files to the user flows they reach, using the knowledge graph and test tags. */
import type { KnowledgeV1, TestV1 } from '../contracts/index.ts';

/** Path words that say where a file lives, not what it does. */
const GENERIC = new Set([
  'src', 'app', 'apps', 'pages', 'page', 'components', 'component', 'lib', 'libs', 'utils', 'util', 'index', 'main',
  'public', 'styles', 'style', 'hooks', 'hook', 'server', 'client', 'api', 'routes', 'route', 'views', 'view',
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'css', 'scss', 'vue', 'svelte', 'html', 'json', 'common', 'shared', 'core',
  'layout', 'types', 'test', 'tests', 'spec', 'qa',
]);

export function tokens(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1 && !GENERIC.has(t));
}

export interface FlowMatch {
  flows: string[];
  /** Test ids to run, in stable order. */
  tests: string[];
  /** Route paths the diff touches, for a short exploration of the changed surface. */
  routes: string[];
  /** Changed files that linked to at least one flow. */
  suspectedFiles: string[];
  /** Per flow: the changed files that reached it. */
  filesByFlow: Record<string, string[]>;
}

function singular(t: string): string {
  return t.length > 3 && t.endsWith('s') ? t.slice(0, -1) : t;
}

export function mapDiffToFlows(files: string[], knowledge: KnowledgeV1 | undefined, tests: TestV1[]): FlowMatch {
  const routeNames = new Map<string, Set<string>>(); // route id -> alias tokens
  for (const r of knowledge?.routes ?? []) {
    const names = new Set([...tokens(r.id), ...tokens(r.path.replace(/[:[\]{}]/g, ' '))]);
    for (const f of knowledge?.features ?? []) {
      if (f.routes.includes(r.id)) for (const t of [...tokens(f.id), ...tokens(f.name)]) names.add(t);
    }
    routeNames.set(r.id, names);
  }

  const flows = new Set<string>();
  const testIds = new Set<string>();
  const routes = new Set<string>();
  const suspected = new Set<string>();
  const filesByFlow: Record<string, string[]> = {};
  const note = (flow: string, file: string) => {
    flows.add(flow);
    suspected.add(file);
    (filesByFlow[flow] ??= []).includes(file) || filesByFlow[flow]!.push(file);
  };

  for (const file of files) {
    const fileTokens = new Set(tokens(file).map(singular));
    const touched = new Set(fileTokens);
    for (const [routeId, names] of routeNames) {
      if ([...names].some((n) => fileTokens.has(singular(n)))) {
        for (const n of names) touched.add(singular(n));
        const route = knowledge?.routes.find((r) => r.id === routeId);
        if (route) routes.add(route.path);
      }
    }
    for (const t of tests) {
      const surface = [...tokens(t.flow), ...t.tags.flatMap(tokens), ...tokens(t.id)].map(singular);
      if (file === t.source || surface.some((s) => touched.has(s))) {
        note(t.flow, file);
        testIds.add(t.id);
      }
    }
  }
  return {
    flows: [...flows].sort(),
    tests: [...testIds].sort(),
    routes: [...routes].sort(),
    suspectedFiles: [...suspected].sort(),
    filesByFlow,
  };
}
