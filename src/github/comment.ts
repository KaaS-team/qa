/**
 * Posts a run's results to a GitHub pull request as one comment. A hidden marker finds the comment
 * on later runs, so the PR keeps one result comment that is edited in place, not a new one per run.
 */
import type { RunV1 } from '../contracts/index.ts';
import { asArray, asRecord, asString, defaultFetcher, getJson, type Fetcher } from '../integrations/http.ts';

export const MARKER = '<!-- kaas-qa:run -->';

const ICON: Record<RunV1['cases'][number]['status'], string> = {
  passed: 'passed',
  failed: 'FAILED',
  error: 'ERROR',
  skipped: 'skipped',
  queued: 'queued',
  running: 'running',
};

/** The target without credentials, query or fragment. */
function safeUrl(u: string): string {
  try {
    const x = new URL(u);
    return `${x.origin}${x.pathname}`;
  } catch {
    return 'the target';
  }
}

/** Markdown for the comment. Only ids, statuses and counts: no messages, so nothing secret can leak. */
export function renderRunComment(run: RunV1, o: { detailsUrl?: string } = {}): string {
  const count = (st: string) => run.cases.filter((c) => c.status === st).length;
  const failed = count('failed') + count('error');
  const head = failed ? `**kaas-qa: ${failed} of ${run.cases.length} failed**` : `**kaas-qa: no failures in ${run.cases.length} tests**`;
  const lines = [MARKER, head, '', `Run \`${run.id}\` against ${safeUrl(run.target_url)} at \`${run.commit.slice(0, 7)}\`.`, '', '| Test | Result |', '| --- | --- |'];
  for (const c of run.cases) lines.push(`| \`${c.test_id.replace(/[|`]/g, '')}\` | ${ICON[c.status]} |`);
  if (o.detailsUrl) lines.push('', `[Details](${o.detailsUrl})`);
  return lines.join('\n').slice(0, 60000);
}

export interface CommentTarget {
  /** owner/name */
  repo: string;
  pr: number;
  token: string;
  /** Override for GitHub Enterprise. */
  apiUrl?: string;
  fetcher?: Fetcher;
}

export interface PostedComment {
  id: number;
  url: string;
  /** True when an earlier result comment was edited. */
  updated: boolean;
}

const REPO = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

/** https://docs.github.com/en/rest/issues/comments */
export async function postRunComment(run: RunV1, t: CommentTarget, o: { detailsUrl?: string } = {}): Promise<PostedComment> {
  if (!REPO.test(t.repo) || t.repo.split('/').some((p) => /^\.+$/.test(p))) throw new Error('repo must be owner/name');
  if (!Number.isInteger(t.pr) || t.pr < 1) throw new Error('pr must be a positive number');
  const f = t.fetcher ?? defaultFetcher;
  const api = (t.apiUrl ?? 'https://api.github.com').replace(/\/$/, '');
  const headers = {
    authorization: `Bearer ${t.token}`,
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'content-type': 'application/json',
  };
  const body = JSON.stringify({ body: renderRunComment(run, o) });
  let existing: Record<string, unknown> | undefined;
  for (let page = 1; page <= 10 && !existing; page++) {
    const list = asArray(await getJson(f, `${api}/repos/${t.repo}/issues/${t.pr}/comments?per_page=100&page=${page}`, { method: 'GET', headers }));
    existing = list.map(asRecord).find((c) => asString(c.body).startsWith(MARKER));
    if (list.length < 100) break;
  }
  const made = asRecord(
    existing
      ? await getJson(f, `${api}/repos/${t.repo}/issues/comments/${Number(existing.id)}`, { method: 'PATCH', headers, body })
      : await getJson(f, `${api}/repos/${t.repo}/issues/${t.pr}/comments`, { method: 'POST', headers, body }),
  );
  return { id: Number(made.id), url: asString(made.html_url), updated: !!existing };
}
