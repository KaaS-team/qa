/**
 * Routes for issues and pull requests (C4). The server asks here first.
 * Returns a Page, null for a path that belongs here but names nothing (a 404), or undefined when the path
 * is not ours.
 *
 *   /issues                      ?status=open|fixed|wont-fix|all &severity=critical|high|medium|low
 *   /issues/:id
 *   /issues/:id/file             ?to=jira|linear
 *   /prs                         ?verdict=fail|unverified|pass|checking
 *   /prs/:number                 ?repo=owner/name when two repos share a number
 */
import type { Store } from './data.ts';
import type { Page } from './layout.ts';
import { issueDetailPage } from './pages/issues-detail.ts';
import { fileIssuePage } from './pages/issues-file.ts';
import { issuesListPage } from './pages/issues-list.ts';
import { prDetailPage } from './pages/prs-detail.ts';
import { prsListPage } from './pages/prs-list.ts';

export function routeIssues(store: Store, parts: string[], q: URLSearchParams): Page | null | undefined {
  const [a, b, c] = parts;
  const get = (k: string) => q.get(k) ?? '';
  if (a === 'issues') {
    if (parts.length === 1) return issuesListPage(store, get('status'), get('severity'));
    if (parts.length === 2) return issueDetailPage(store, b as string) ?? null;
    if (parts.length === 3 && c === 'file') return fileIssuePage(store, b as string, get('to')) ?? null;
    return null;
  }
  if (a === 'prs') {
    if (parts.length === 1) return prsListPage(store, get('verdict'));
    if (parts.length === 2) return prDetailPage(store, b as string, get('repo')) ?? null;
    return null;
  }
  return undefined;
}

/** Pull requests with a verdict, for the nav count. */
export function prCount(store: Store): number {
  return new Set(store.verdicts().map((v) => `${v.pr.repo}#${v.pr.number}`)).size;
}
