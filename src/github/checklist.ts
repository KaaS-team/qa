/**
 * The live PR checklist: one comment that lists every affected flow as pending, passed, failed or
 * skipped, and is edited in place on each run, plus the single `qa:risk:<level>` label.
 */
import { asArray, asRecord, asString, defaultFetcher, getJson, type Fetcher } from '../integrations/http.ts';

export const CHECKLIST_MARKER = '<!-- kaas-qa:checklist -->';

export type ChecklistStatus = 'pending' | 'passed' | 'failed' | 'skipped';
export type RiskLevel = 'low' | 'medium' | 'high' | 'unknown';

export interface ChecklistItem {
  flow: string;
  test_id: string;
  status: ChecklistStatus;
}

const BOX: Record<ChecklistStatus, string> = { pending: '[ ]', passed: '[x]', failed: '[ ]', skipped: '[ ]' };
const WORD: Record<ChecklistStatus, string> = { pending: 'pending', passed: 'passed', failed: 'FAILED', skipped: 'skipped' };

/** Markdown for the comment. Ids, flow names and statuses only, so nothing secret can leak. */
export function renderChecklist(items: ChecklistItem[], o: { title: string; risk?: RiskLevel }): string {
  const clean = (s: string) => s.replace(/[|`\r\n]/g, ' ').trim();
  const lines = [CHECKLIST_MARKER, `**kaas-qa: ${clean(o.title)}**`];
  if (o.risk) lines.push('', `Risk: ${o.risk}`);
  lines.push('');
  if (items.length === 0) lines.push('No flows are affected by this change.');
  for (const i of items) lines.push(`- ${BOX[i.status]} ${clean(i.flow)} (\`${clean(i.test_id)}\`): ${WORD[i.status]}`);
  return lines.join('\n').slice(0, 60000);
}

export interface PrTarget {
  /** owner/name */
  repo: string;
  pr: number;
  token: string;
  apiUrl?: string;
  fetcher?: Fetcher;
}

const REPO = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

function setup(t: PrTarget) {
  if (!REPO.test(t.repo) || t.repo.split('/').some((p) => /^\.+$/.test(p))) throw new Error('repo must be owner/name');
  if (!Number.isInteger(t.pr) || t.pr < 1) throw new Error('pr must be a positive number');
  return {
    f: t.fetcher ?? defaultFetcher,
    api: (t.apiUrl ?? 'https://api.github.com').replace(/\/$/, ''),
    headers: {
      authorization: `Bearer ${t.token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'content-type': 'application/json',
    },
  };
}

/** Creates the checklist comment, or edits the one an earlier run left. */
export async function postChecklist(items: ChecklistItem[], t: PrTarget, o: { title: string; risk?: RiskLevel }): Promise<{ id: number; url: string; updated: boolean }> {
  const { f, api, headers } = setup(t);
  const body = JSON.stringify({ body: renderChecklist(items, o) });
  let existing: Record<string, unknown> | undefined;
  for (let page = 1; page <= 10 && !existing; page++) {
    const list = asArray(await getJson(f, `${api}/repos/${t.repo}/issues/${t.pr}/comments?per_page=100&page=${page}`, { method: 'GET', headers }));
    existing = list.map(asRecord).find((c) => asString(c.body).startsWith(CHECKLIST_MARKER));
    if (list.length < 100) break;
  }
  const made = asRecord(
    existing
      ? await getJson(f, `${api}/repos/${t.repo}/issues/comments/${Number(existing.id)}`, { method: 'PATCH', headers, body })
      : await getJson(f, `${api}/repos/${t.repo}/issues/${t.pr}/comments`, { method: 'POST', headers, body }),
  );
  return { id: Number(made.id), url: asString(made.html_url), updated: !!existing };
}

export const RISK_PREFIX = 'qa:risk:';

/** Leaves exactly one qa:risk label on the PR: removes other levels, adds the wanted one. */
export async function setRiskLabel(risk: RiskLevel, t: PrTarget): Promise<{ label: string; removed: string[] }> {
  const { f, api, headers } = setup(t);
  const label = `${RISK_PREFIX}${risk}`;
  const have = asArray(await getJson(f, `${api}/repos/${t.repo}/issues/${t.pr}/labels?per_page=100`, { method: 'GET', headers }))
    .map((l) => asString(asRecord(l).name))
    .filter((n) => n.startsWith(RISK_PREFIX));
  const removed = have.filter((n) => n !== label);
  for (const n of removed) await getJson(f, `${api}/repos/${t.repo}/issues/${t.pr}/labels/${encodeURIComponent(n)}`, { method: 'DELETE', headers });
  if (!have.includes(label)) await getJson(f, `${api}/repos/${t.repo}/issues/${t.pr}/labels`, { method: 'POST', headers, body: JSON.stringify({ labels: [label] }) });
  return { label, removed };
}
