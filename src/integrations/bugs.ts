/** Files bugs to Jira and Linear. A fingerprint keeps one open bug per failure. */
import { createHash } from 'node:crypto';
import { jiraAuth, type TrackerAuth } from './criteria.ts';
import { asArray, asRecord, asString, getJson, type Fetcher } from './http.ts';

export interface BugReport {
  /** Flow or test the failure belongs to. */
  flow: string;
  title: string;
  repro_steps: string[];
  expected: string;
  actual: string;
  evidence_links: string[];
}

export type BugTarget =
  | { tracker: 'jira'; site: string; project: string; auth: TrackerAuth }
  | { tracker: 'linear'; teamId: string; auth: TrackerAuth };

export interface FiledBug {
  id: string;
  url: string;
  fingerprint: string;
  duplicate: boolean;
}

/** Same flow and same expected result with the same failing text gives the same fingerprint. Digits and case are ignored. */
export function fingerprint(bug: Pick<BugReport, 'flow' | 'expected' | 'actual'>): string {
  const norm = (s: string) => s.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
  return createHash('sha256').update([bug.flow, bug.expected, bug.actual].map(norm).join('\n')).digest('hex').slice(0, 16);
}

/** Drops stack frames so operator detail stays out of the customer's tracker. */
export function cleanText(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((l) => !/^\s*at\s+\S+.*(\(.*:\d+:\d+\)|:\d+:\d+)\s*$/.test(l))
    .join('\n')
    .trim();
}

export function bugBody(bug: BugReport, fp: string): string {
  const steps = bug.repro_steps.map((s, i) => `${i + 1}. ${s}`).join('\n');
  const links = bug.evidence_links.map((l) => `- ${l}`).join('\n');
  return [
    '## Steps to reproduce',
    steps,
    '',
    '## Expected',
    cleanText(bug.expected),
    '',
    '## Actual',
    cleanText(bug.actual),
    '',
    '## Evidence',
    links || '- none',
    '',
    `kaas-fingerprint: ${fp}`,
  ].join('\n');
}

export async function fileBug(fetcher: Fetcher, target: BugTarget, bug: BugReport): Promise<FiledBug> {
  const fp = fingerprint(bug);
  return target.tracker === 'jira' ? fileJira(fetcher, target, bug, fp) : fileLinear(fetcher, target, bug, fp);
}

async function fileJira(fetcher: Fetcher, t: Extract<BugTarget, { tracker: 'jira' }>, bug: BugReport, fp: string): Promise<FiledBug> {
  const headers = { authorization: jiraAuth(t.auth), 'content-type': 'application/json', accept: 'application/json' };
  const jql = `project = "${t.project}" AND statusCategory != Done AND text ~ "kaas-fingerprint ${fp}"`;
  const found = asRecord(await getJson(fetcher, `${t.site}/rest/api/3/search/jql`, { method: 'POST', headers, body: JSON.stringify({ jql, fields: ['summary'], maxResults: 1 }) }));
  const hit = asRecord(asArray(found.issues)[0]);
  if (asString(hit.key)) return { id: asString(hit.key), url: `${t.site}/browse/${asString(hit.key)}`, fingerprint: fp, duplicate: true };
  const text = bugBody(bug, fp);
  const doc = { type: 'doc', version: 1, content: text.split('\n').map((line) => ({ type: 'paragraph', content: line ? [{ type: 'text', text: line }] : [] })) };
  const body = { fields: { project: { key: t.project }, issuetype: { name: 'Bug' }, summary: bug.title, description: doc, labels: ['kaas-qa'] } };
  const made = asRecord(await getJson(fetcher, `${t.site}/rest/api/3/issue`, { method: 'POST', headers, body: JSON.stringify(body) }));
  const key = asString(made.key);
  return { id: key, url: `${t.site}/browse/${key}`, fingerprint: fp, duplicate: false };
}

async function fileLinear(fetcher: Fetcher, t: Extract<BugTarget, { tracker: 'linear' }>, bug: BugReport, fp: string): Promise<FiledBug> {
  const headers = { authorization: t.auth.token, 'content-type': 'application/json' };
  const gql = async (query: string, variables: Record<string, unknown>) =>
    asRecord(asRecord(await getJson(fetcher, 'https://api.linear.app/graphql', { method: 'POST', headers, body: JSON.stringify({ query, variables }) })).data);
  const search = await gql(
    'query($t:ID!,$fp:String!){issues(first:1,filter:{team:{id:{eq:$t}},state:{type:{nin:["completed","canceled"]}},description:{contains:$fp}}){nodes{identifier url}}}',
    { t: t.teamId, fp: `kaas-fingerprint: ${fp}` },
  );
  const hit = asRecord(asArray(asRecord(search.issues).nodes)[0]);
  if (asString(hit.identifier)) return { id: asString(hit.identifier), url: asString(hit.url), fingerprint: fp, duplicate: true };
  const made = asRecord(asRecord(await gql(
    'mutation($i:IssueCreateInput!){issueCreate(input:$i){success issue{identifier url}}}',
    { i: { teamId: t.teamId, title: bug.title, description: bugBody(bug, fp) } },
  )).issueCreate);
  const issue = asRecord(made.issue);
  if (made.success !== true || !asString(issue.identifier)) throw new Error('Linear did not create the issue');
  return { id: asString(issue.identifier), url: asString(issue.url), fingerprint: fp, duplicate: false };
}
