/** Two-way sync with Jira and Linear: pull closed tickets in, push new issues out. */
import { fileBug, type BugReport, type BugTarget } from './bugs.ts';
import { jiraAuth } from './criteria.ts';
import { asRecord, asString, getJson, type Fetcher } from './http.ts';
import type { ExternalRef, IssueRecord, IssueStore } from '../tracker/lifecycle.ts';

export interface SyncResult {
  pulled: string[];
  pushed: { fingerprint: string; id: string; url: string; duplicate: boolean }[];
  errors: string[];
}

/** True when the ticket is done (Jira status category done; Linear completed or canceled). */
export async function ticketClosed(fetcher: Fetcher, target: BugTarget, ref: ExternalRef): Promise<boolean> {
  if (target.tracker === 'jira') {
    const headers = { authorization: jiraAuth(target.auth), accept: 'application/json' };
    const res = asRecord(await getJson(fetcher, `${target.site}/rest/api/3/issue/${encodeURIComponent(ref.id)}?fields=status`, { headers }));
    const status = asRecord(asRecord(res.fields).status);
    return asString(asRecord(status.statusCategory).key) === 'done';
  }
  const headers = { authorization: target.auth.token, 'content-type': 'application/json' };
  const body = JSON.stringify({ query: 'query($id:String!){issue(id:$id){state{type}}}', variables: { id: ref.id } });
  const res = asRecord(await getJson(fetcher, 'https://api.linear.app/graphql', { method: 'POST', headers, body }));
  const type = asString(asRecord(asRecord(asRecord(res.data).issue).state).type);
  return type === 'completed' || type === 'canceled';
}

function reportFor(i: IssueRecord): BugReport {
  return {
    flow: `${i.mode}/${i.kind}`,
    title: i.title,
    repro_steps: [],
    expected: 'No problem of this kind',
    actual: i.detail ?? i.title,
    evidence_links: i.evidence_refs,
  };
}

/** Pull first (tickets closed there resolve here), then push open issues that have no ticket. Mutates the store. */
export async function syncIssues(fetcher: Fetcher, target: BugTarget, store: IssueStore, opts: { push?: boolean; pull?: boolean } = {}): Promise<SyncResult> {
  const result: SyncResult = { pulled: [], pushed: [], errors: [] };
  if (opts.pull !== false) {
    for (const i of store.issues) {
      if (i.status !== 'open' || !i.external || i.external.tracker !== target.tracker) continue;
      try {
        if (await ticketClosed(fetcher, target, i.external)) {
          i.status = 'resolved';
          i.resolved_by = 'tracker';
          result.pulled.push(i.fingerprint);
        }
      } catch (e) {
        result.errors.push(`pull ${i.external.id}: ${e instanceof Error ? e.message : 'failed'}`);
      }
    }
  }
  if (opts.push !== false) {
    for (const i of store.issues) {
      if (i.status !== 'open' || i.external) continue;
      try {
        const filed = await fileBug(fetcher, target, reportFor(i));
        i.external = { tracker: target.tracker, id: filed.id, url: filed.url };
        result.pushed.push({ fingerprint: i.fingerprint, id: filed.id, url: filed.url, duplicate: filed.duplicate });
      } catch (e) {
        result.errors.push(`push ${i.fingerprint}: ${e instanceof Error ? e.message : 'failed'}`);
      }
    }
  }
  return result;
}
