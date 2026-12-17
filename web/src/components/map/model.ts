/**
 * The app map model: the `/api/v1/map` body, a layered layout for the graph, and the hash the page navigates by.
 * Pure, so test/web-map.test.ts checks it without a browser or a build.
 */
export type TestStatus = 'passed' | 'failed' | 'error' | 'skipped' | 'queued' | 'running' | 'not-run';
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

export interface MapEdge {
  from: string;
  to: string;
  action: string;
}

export interface AppMap {
  app: string;
  generated_at: string;
  summary: { pages: number; pages_covered: number; flows: number; flows_covered: number; tests: number; tests_unmapped: number };
  pages: MapPage[];
  flows: MapFlow[];
  edges: MapEdge[];
  unmapped: MapTest[];
}

export interface MapBody {
  map: AppMap | null;
}

export type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'mute';

/** The words and chip tone for each coverage state. */
export const COVERAGE: Record<Coverage, { label: string; tone: Tone }> = {
  passing: { label: 'Covered, passing', tone: 'ok' },
  failing: { label: 'Covered, failing', tone: 'bad' },
  unrun: { label: 'Covered, not run', tone: 'warn' },
  untested: { label: 'No tests', tone: 'mute' },
};

export const STATUS: Record<TestStatus, { label: string; tone: Tone }> = {
  passed: { label: 'Passed', tone: 'ok' },
  failed: { label: 'Failed', tone: 'bad' },
  error: { label: 'Error', tone: 'bad' },
  skipped: { label: 'Skipped', tone: 'mute' },
  queued: { label: 'Queued', tone: 'info' },
  running: { label: 'Running', tone: 'info' },
  'not-run': { label: 'Not run', tone: 'warn' },
};

/** `3 of 4 (75%)`, or `none` when there is nothing to cover. */
export function ratio(covered: number, total: number): string {
  if (total === 0) return 'none';
  return `${covered} of ${total} (${Math.round((covered / total) * 100)}%)`;
}

export const NODE = { w: 176, h: 52, colGap: 80, rowGap: 20, pad: 16 } as const;

export interface PlacedNode {
  id: string;
  x: number;
  y: number;
  col: number;
  row: number;
}

export interface PlacedEdge extends MapEdge {
  /** An SVG path from the right side of `from` to the left side of `to`, or a loop back when `to` sits left of it. */
  d: string;
}

export interface Layout {
  width: number;
  height: number;
  nodes: PlacedNode[];
  edges: PlacedEdge[];
}

/**
 * Columns by longest link path: start pages (no incoming link; `/` first) sit in column 0 and every page sits one
 * column right of the furthest page that links to it, so a link points right wherever the graph allows. Links that
 * close a cycle are left out of the depth and drawn as arcs. A page in a cycle with no start gets its own start.
 * Rows keep path order.
 */
export function layout(pages: Pick<MapPage, 'id' | 'path'>[], edges: MapEdge[]): Layout {
  const ids = new Set(pages.map((p) => p.id));
  const links = edges.filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to);
  const home = (p: { path: string }) => (p.path === '/' ? 0 : 1);
  const byPath = [...pages].sort((a, b) => home(a) - home(b) || a.path.localeCompare(b.path) || a.id.localeCompare(b.id));
  const incoming = new Set(links.map((e) => e.to));
  // Depth-first from the starts, in path order: a link to a page still on the stack closes a cycle. The pages come
  // out in reverse finishing order, which is a topological order of the links that are left.
  const state = new Map<string, 'open' | 'done'>();
  const back = new Set<MapEdge>();
  const order: string[] = [];
  const visit = (id: string) => {
    state.set(id, 'open');
    for (const e of links) {
      if (e.from !== id) continue;
      const s = state.get(e.to);
      if (s === 'open') back.add(e);
      else if (!s) visit(e.to);
    }
    state.set(id, 'done');
    order.unshift(id);
  };
  for (const p of byPath) if (!incoming.has(p.id) && !state.has(p.id)) visit(p.id);
  for (const p of byPath) if (!state.has(p.id)) visit(p.id);
  const depth = new Map<string, number>(order.map((id) => [id, 0]));
  for (const id of order) {
    for (const e of links) {
      if (e.from === id && !back.has(e)) depth.set(e.to, Math.max(depth.get(e.to) as number, (depth.get(id) as number) + 1));
    }
  }

  const rows = new Map<number, number>();
  const nodes: PlacedNode[] = byPath.map((p) => {
    const col = depth.get(p.id) as number;
    const row = rows.get(col) ?? 0;
    rows.set(col, row + 1);
    return { id: p.id, col, row, x: NODE.pad + col * (NODE.w + NODE.colGap), y: NODE.pad + row * (NODE.h + NODE.rowGap) };
  });
  const at = new Map(nodes.map((n) => [n.id, n]));
  const step = NODE.h + NODE.rowGap;
  /** The middle of the row gap nearest `y`: gap k sits just above row k, so gap 0 is above the first row. */
  const gapY = (y: number): number => NODE.pad - NODE.rowGap / 2 + step * Math.max(0, Math.round((y - NODE.pad + NODE.rowGap / 2) / step));
  const placed: PlacedEdge[] = links.map((e) => {
    const a = at.get(e.from) as PlacedNode;
    const b = at.get(e.to) as PlacedNode;
    const y1 = a.y + NODE.h / 2;
    const y2 = b.y + NODE.h / 2;
    if (b.col === a.col + 1) {
      const x1 = a.x + NODE.w;
      const x2 = b.x;
      const mid = (x1 + x2) / 2;
      return { ...e, d: `M${x1} ${y1} C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}` };
    }
    if (b.col > a.col) {
      // A link that skips columns runs along the gap between two rows, which no box ever fills, so it never passes
      // behind a page in a column it crosses. It takes the gap nearest the middle of its two ends.
      const x1 = a.x + NODE.w;
      const x2 = b.x;
      const g = NODE.colGap / 2;
      const yc = gapY((y1 + y2) / 2);
      return { ...e, d: `M${x1} ${y1} C${x1 + g} ${y1} ${x1 + g} ${yc} ${x1 + NODE.colGap} ${yc} L${x2 - NODE.colGap} ${yc} C${x2 - g} ${yc} ${x2 - g} ${y2} ${x2} ${y2}` };
    }
    // Same column or a link back: leave from the bottom, arc below, arrive at the bottom.
    const x1 = a.x + NODE.w / 2;
    const x2 = b.x + NODE.w / 2 + (b.id === a.id ? 0 : 8);
    const low = Math.max(a.y, b.y) + NODE.h + NODE.rowGap * 0.8;
    return { ...e, d: `M${x1} ${a.y + NODE.h} C${x1} ${low} ${x2} ${low} ${x2} ${b.y + NODE.h}` };
  });
  const cols = Math.max(0, ...nodes.map((n) => n.col + 1));
  const maxRows = Math.max(0, ...rows.values());
  return {
    width: cols ? NODE.pad * 2 + cols * NODE.w + (cols - 1) * NODE.colGap : 0,
    height: maxRows ? NODE.pad * 2 + maxRows * NODE.h + (maxRows - 1) * NODE.rowGap + NODE.rowGap : 0,
    nodes,
    edges: placed,
  };
}

export type Focus = { kind: 'page' | 'flow'; id: string } | undefined;

/** `#page=checkout` or `#flow=login`; anything else focuses nothing. */
export function parseHash(hash: string): Focus {
  const m = /^#?(page|flow)=(.+)$/.exec(hash);
  if (!m) return undefined;
  try {
    return { kind: m[1] as 'page' | 'flow', id: decodeURIComponent(m[2] as string) };
  } catch {
    return undefined;
  }
}

export const hashFor = (kind: 'page' | 'flow', id: string): string => `#${kind}=${encodeURIComponent(id)}`;

/** The pages a focus lights up: the page itself, or every page of the flow. Empty when the id is unknown. */
export function highlighted(map: AppMap, focus: Focus): Set<string> {
  if (!focus) return new Set();
  if (focus.kind === 'page') return new Set(map.pages.some((p) => p.id === focus.id) ? [focus.id] : []);
  return new Set(map.flows.find((f) => f.id === focus.id)?.pages ?? []);
}

/** Pages one link away, with the action that takes the user there or brings them here. */
export function neighbours(map: AppMap, pageId: string): { out: MapEdge[]; in: MapEdge[] } {
  return { out: map.edges.filter((e) => e.from === pageId), in: map.edges.filter((e) => e.to === pageId) };
}
