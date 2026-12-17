/** Posts a verdict as a GitHub check run or a GitLab commit status. fetch is injectable for tests. */
import type { VerdictV1 } from '../contracts/index.ts';

type Fetch = typeof fetch;

export const CHECK_NAME = 'kaas-qa';

const CONCLUSION: Record<VerdictV1['verdict'], string> = {
  pass: 'success',
  fail: 'failure',
  unverified: 'neutral',
  skipped: 'skipped',
};

const TITLE: Record<VerdictV1['verdict'], string> = {
  pass: 'Verified: affected flows pass',
  fail: 'Failed: an affected flow is broken',
  unverified: 'Unverified: not enough evidence',
  skipped: 'Skipped: nothing to verify',
};

const OUTCOME_TITLE: Record<NonNullable<VerdictV1['outcome']>, string> = {
  'fully-verified': 'Fully verified: every affected flow passed',
  'partially-verified': 'Partially verified: some affected flows were not tested',
  'bugs-found': 'Bugs found: an affected flow is broken',
  'cant-verify': "Can't verify: nothing could be tested",
};

/** The check title: the outcome when the verdict has one, else the older verdict title. */
export function checkTitle(v: VerdictV1): string {
  return v.outcome ? OUTCOME_TITLE[v.outcome] : TITLE[v.verdict];
}

export function renderSummary(v: VerdictV1): string {
  const lines = [`**${checkTitle(v)}**`, ''];
  if (v.risk) lines.push(`Risk: ${v.risk}`, '');
  if (v.affected_flows.length) lines.push(`Flows: ${v.affected_flows.join(', ')}`, '');
  for (const r of v.reasons) lines.push(`- ${r.test_id ? `${r.test_id}: ` : ''}${r.message}`);
  const a = v.for_agent;
  if (v.verdict === 'fail') {
    lines.push('', '### For a coding agent');
    if (a.failing_step) lines.push(`Failing step: ${a.failing_step}`);
    if (a.expected) lines.push(`Expected: ${a.expected}`);
    if (a.actual) lines.push(`Actual: ${a.actual}`);
    a.repro_steps.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
    if (a.repro_command) lines.push('', `Repro: \`${a.repro_command}\``);
    if (a.evidence_links?.length) lines.push('', `Evidence: ${a.evidence_links.join(', ')}`);
  }
  return lines.join('\n');
}

export interface PostOptions {
  token: string;
  fetch?: Fetch;
  /** Override for GitHub Enterprise or GitLab self-hosted. */
  apiUrl?: string;
}

async function send(f: Fetch, url: string, headers: Record<string, string>, body: unknown): Promise<unknown> {
  const res = await f(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`Posting the result failed with HTTP ${res.status}.`);
  return res.json();
}

/** https://docs.github.com/en/rest/checks/runs#create-a-check-run */
export async function postGithubCheck(v: VerdictV1, o: PostOptions): Promise<unknown> {
  const api = o.apiUrl ?? 'https://api.github.com';
  return send(
    o.fetch ?? fetch,
    `${api}/repos/${v.pr.repo}/check-runs`,
    { authorization: `Bearer ${o.token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
    {
      name: CHECK_NAME,
      head_sha: v.pr.head_sha,
      status: 'completed',
      conclusion: CONCLUSION[v.verdict],
      output: { title: checkTitle(v), summary: renderSummary(v).slice(0, 60000) },
    },
  );
}

/** https://docs.gitlab.com/ee/api/commits.html#set-the-pipeline-status-of-a-commit */
export async function postGitlabStatus(v: VerdictV1, o: PostOptions & { projectId: string }): Promise<unknown> {
  const api = o.apiUrl ?? 'https://gitlab.com/api/v4';
  const state = v.verdict === 'pass' ? 'success' : v.verdict === 'fail' ? 'failed' : 'skipped';
  return send(
    o.fetch ?? fetch,
    `${api}/projects/${encodeURIComponent(o.projectId)}/statuses/${v.pr.head_sha}`,
    { 'private-token': o.token },
    { state, name: CHECK_NAME, description: TITLE[v.verdict].slice(0, 140) },
  );
}
