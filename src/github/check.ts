/**
 * Posts a run's results to GitHub as a check run on a commit. The summary is the same ids, statuses
 * and counts as the PR comment, so nothing secret can leak into the checks tab.
 */
import type { RunV1 } from '../contracts/index.ts';
import { asRecord, asString, defaultFetcher, getJson, type Fetcher } from '../integrations/http.ts';
import { renderRunComment, MARKER } from './comment.ts';

export const RUN_CHECK_NAME = 'kaas-qa run';

export interface RunCheck {
  status: 'in_progress' | 'completed';
  conclusion?: 'success' | 'failure' | 'neutral';
  title: string;
}

/** A run still going is in progress; any failed or errored case fails it; a run with no cases is neutral. */
export function runCheck(run: RunV1): RunCheck {
  const count = (st: string) => run.cases.filter((c) => c.status === st).length;
  if (!run.ended_at || count('queued') + count('running') > 0) return { status: 'in_progress', title: `Running ${run.cases.length} tests` };
  const failed = count('failed') + count('error');
  if (failed) return { status: 'completed', conclusion: 'failure', title: `${failed} of ${run.cases.length} failed` };
  if (!run.cases.length) return { status: 'completed', conclusion: 'neutral', title: 'No tests ran' };
  return { status: 'completed', conclusion: 'success', title: `No failures in ${run.cases.length} tests` };
}

export interface CheckTarget {
  /** owner/name */
  repo: string;
  /** The commit the check run attaches to. */
  sha: string;
  token: string;
  /** Override for GitHub Enterprise. */
  apiUrl?: string;
  fetcher?: Fetcher;
}

export interface PostedCheck {
  id: number;
  url: string;
  conclusion?: string;
}

const REPO = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

/** https://docs.github.com/en/rest/checks/runs#create-a-check-run */
export async function postRunCheck(run: RunV1, t: CheckTarget, o: { detailsUrl?: string } = {}): Promise<PostedCheck> {
  if (!REPO.test(t.repo) || t.repo.split('/').some((p) => /^\.+$/.test(p))) throw new Error('repo must be owner/name');
  if (!/^[0-9a-f]{7,40}$/i.test(t.sha)) throw new Error('sha must be a commit hash');
  const f = t.fetcher ?? defaultFetcher;
  const api = (t.apiUrl ?? 'https://api.github.com').replace(/\/$/, '');
  const c = runCheck(run);
  const summary = renderRunComment(run).slice(MARKER.length + 1);
  const body: Record<string, unknown> = {
    name: RUN_CHECK_NAME,
    head_sha: t.sha,
    external_id: run.id,
    status: c.status,
    output: { title: c.title, summary },
    ...(c.conclusion ? { conclusion: c.conclusion, completed_at: run.ended_at } : {}),
    ...(o.detailsUrl ? { details_url: o.detailsUrl } : {}),
  };
  const made = asRecord(
    await getJson(f, `${api}/repos/${t.repo}/check-runs`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${t.token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    }),
  );
  return { id: Number(made.id), url: asString(made.html_url), conclusion: c.conclusion };
}
