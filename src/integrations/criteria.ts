/** Reads acceptance criteria from the issue a PR links to (GitHub, Linear, Jira) and turns each into a check. */
import { asArray, asRecord, asString, getJson, type Fetcher } from './http.ts';

export type Tracker = 'github' | 'linear' | 'jira';

export interface IssueRef {
  tracker: Tracker;
  /** GitHub: owner/repo#n. Linear: team key and number, such as ENG-12. Jira: key such as PAY-7. */
  id: string;
  /** Jira site origin or GitHub repo, when the link carries it. */
  site?: string;
}

export interface Check {
  id: string;
  title: string;
  source: IssueRef;
}

/** Finds the first linked issue in a PR body. Explicit links win over bare keys. */
export function findIssueRef(body: string, repo: string): IssueRef | undefined {
  const linear = body.match(/https:\/\/linear\.app\/[^/\s]+\/issue\/([A-Z][A-Z0-9]+-\d+)/);
  if (linear?.[1]) return { tracker: 'linear', id: linear[1] };
  const jira = body.match(/(https:\/\/[a-z0-9-]+\.atlassian\.net)\/browse\/([A-Z][A-Z0-9]+-\d+)/);
  if (jira?.[1] && jira[2]) return { tracker: 'jira', id: jira[2], site: jira[1] };
  const ghUrl = body.match(/https:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/issues\/(\d+)/);
  if (ghUrl?.[1] && ghUrl[2]) return { tracker: 'github', id: `${ghUrl[1]}#${ghUrl[2]}`, site: ghUrl[1] };
  const closes = body.match(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)/i);
  if (closes?.[1]) return { tracker: 'github', id: `${repo}#${closes[1]}`, site: repo };
  return undefined;
}

/**
 * Pulls criteria from an issue body. Order of preference:
 * 1. list items under a heading that says "acceptance criteria";
 * 2. task-list items anywhere ("- [ ] ...").
 */
export function parseCriteria(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  let inSection = false;
  for (const line of lines) {
    const heading = line.match(/^\s{0,3}(?:#{1,6}\s+|\*\*)(.+?)(?:\*\*)?:?\s*$/);
    if (heading?.[1]) {
      inSection = /acceptance criteria/i.test(heading[1]);
      continue;
    }
    if (/^\s*acceptance criteria:?\s*$/i.test(line)) {
      inSection = true;
      continue;
    }
    const item = line.match(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+?)\s*$/);
    if (inSection && item?.[1]) out.push(item[1]);
    else if (inSection && line.trim() === '' ) continue;
    else if (inSection && !item) inSection = false;
  }
  if (out.length > 0) return out;
  for (const line of lines) {
    const task = line.match(/^\s*[-*+]\s+\[[ xX]\]\s+(.+?)\s*$/);
    if (task?.[1]) out.push(task[1]);
  }
  return out;
}

export interface TrackerAuth {
  /** Token the customer put in config. Never read from the environment. */
  token: string;
  /** Jira only: account email for basic auth. */
  email?: string;
}

/** Fetches the issue body text for a ref. */
export async function fetchIssueText(fetcher: Fetcher, ref: IssueRef, auth: TrackerAuth): Promise<string> {
  if (ref.tracker === 'github') {
    const [repo, num] = ref.id.split('#');
    const data = asRecord(
      await getJson(fetcher, `https://api.github.com/repos/${repo}/issues/${num}`, {
        headers: { authorization: `Bearer ${auth.token}`, accept: 'application/vnd.github+json' },
      }),
    );
    return asString(data.body);
  }
  if (ref.tracker === 'linear') {
    const data = asRecord(
      await getJson(fetcher, 'https://api.linear.app/graphql', {
        method: 'POST',
        headers: { authorization: auth.token, 'content-type': 'application/json' },
        body: JSON.stringify({ query: 'query($id:String!){issue(id:$id){description}}', variables: { id: ref.id } }),
      }),
    );
    return asString(asRecord(asRecord(data.data).issue).description);
  }
  const site = ref.site ?? '';
  const data = asRecord(
    await getJson(fetcher, `${site}/rest/api/3/issue/${ref.id}?fields=description`, {
      headers: { authorization: jiraAuth(auth), accept: 'application/json' },
    }),
  );
  return adfToText(asRecord(data.fields).description);
}

export function jiraAuth(auth: TrackerAuth): string {
  return `Basic ${Buffer.from(`${auth.email ?? ''}:${auth.token}`).toString('base64')}`;
}

/** Flattens Atlassian Document Format to text, one line per block, list items marked with "- ". */
export function adfToText(node: unknown): string {
  const n = asRecord(node);
  const type = asString(n.type);
  if (type === 'text') return asString(n.text);
  const kids = asArray(n.content);
  if (type === 'listItem') return `- ${kids.map(adfToText).join(' ').trim()}\n`;
  const inner = kids.map(adfToText).join('');
  return type === 'paragraph' || type === 'heading' ? `${type === 'heading' ? '## ' : ''}${inner}\n` : inner;
}

/** One check per criterion, with a stable id so reruns line up. */
export function criteriaToChecks(criteria: string[], source: IssueRef): Check[] {
  return criteria.map((title, i) => ({ id: `${source.id}#ac${i + 1}`, title, source }));
}

export async function loadChecks(fetcher: Fetcher, prBody: string, repo: string, auth: Partial<Record<Tracker, TrackerAuth>>): Promise<Check[]> {
  const ref = findIssueRef(prBody, repo);
  const a = ref ? auth[ref.tracker] : undefined;
  if (!ref || !a) return [];
  return criteriaToChecks(parseCriteria(await fetchIssueText(fetcher, ref, a)), ref);
}
