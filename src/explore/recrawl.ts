/** Nightly re-crawl: explore again, then mark routes that stopped answering as stale instead of dropping them at once. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { KnowledgeV1 } from '../contracts/knowledge.v1.ts';
import { explore, type ExploreOptions, type ExploreResult } from './explore.ts';

export interface StaleNode {
  id: string;
  path: string;
  /** ISO time of the first re-crawl that missed it. */
  since: string;
  /** Consecutive re-crawls that missed it. */
  misses: number;
}

export interface StaleFile {
  generated_at: string;
  stale: StaleNode[];
}

export interface RecrawlResult extends ExploreResult {
  stale: StaleNode[];
  /** Routes that were stale and answered again. */
  revived: string[];
  /** Routes dropped after too many misses. */
  removed: string[];
}

export const staleFile = (cwd: string) => join(cwd, '.kaas-qa', 'knowledge', 'stale.json');
const knowledgeFile = (cwd: string) => join(cwd, '.kaas-qa', 'knowledge', 'knowledge.json');

function readJson<T>(p: string): T | null {
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as T;
  } catch {
    return null;
  }
}

export function readStale(cwd: string): StaleNode[] {
  const f = readJson<StaleFile>(staleFile(cwd));
  return Array.isArray(f?.stale) ? f.stale : [];
}

export interface RecrawlOptions extends ExploreOptions {
  /** Consecutive misses before a stale route is removed. Default 3. */
  maxMisses?: number;
}

export async function recrawl(opts: RecrawlOptions): Promise<RecrawlResult> {
  const now = opts.now ?? (() => new Date());
  const previous = readJson<KnowledgeV1>(knowledgeFile(opts.cwd));
  const priorStale = new Map(readStale(opts.cwd).map((s) => [s.id, s]));
  const result = await explore({ scouts: 3, verify: true, ...opts });
  // A truncated crawl cannot say a route is gone, only that it was not reached.
  if (!previous || result.truncated) {
    writeFileSync(staleFile(opts.cwd), `${JSON.stringify({ generated_at: now().toISOString(), stale: [...priorStale.values()] }, null, 2)}\n`);
    return { ...result, stale: [...priorStale.values()], revived: [], removed: [] };
  }

  const fresh = new Set(result.knowledge.routes.map((r) => r.id));
  const max = opts.maxMisses ?? 3;
  const stale: StaleNode[] = [];
  const removed: string[] = [];
  const keep = [];
  for (const r of previous.routes) {
    if (fresh.has(r.id)) continue;
    const before = priorStale.get(r.id);
    const misses = (before?.misses ?? 0) + 1;
    if (misses >= max) removed.push(r.id);
    else {
      stale.push({ id: r.id, path: r.path, since: before?.since ?? now().toISOString(), misses });
      keep.push(r);
    }
  }
  const revived = [...priorStale.keys()].filter((id) => fresh.has(id));

  const kept = new Set([...fresh, ...keep.map((r) => r.id)]);
  const knowledge: KnowledgeV1 = {
    ...result.knowledge,
    routes: [...result.knowledge.routes, ...keep],
    edges: [...result.knowledge.edges, ...previous.edges.filter((e) => (!fresh.has(e.from) || !fresh.has(e.to)) && kept.has(e.from) && kept.has(e.to))],
  };
  writeFileSync(knowledgeFile(opts.cwd), `${JSON.stringify(knowledge, null, 2)}\n`);
  writeFileSync(staleFile(opts.cwd), `${JSON.stringify({ generated_at: now().toISOString(), stale }, null, 2)}\n`);
  return { ...result, knowledge, stale, revived, removed };
}
