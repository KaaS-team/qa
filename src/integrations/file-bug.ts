/** Shared by `kaas-qa file-bug` and the MCP tool: validate input, file the bug, return a customer-safe result. */
import { readFileSync } from 'node:fs';
import { fileBug, type BugReport, type BugTarget, type FiledBug } from './bugs.ts';
import { defaultFetcher, asRecord, asString, asArray, type Fetcher } from './http.ts';

/** Input file: { tracker, site?, project?, teamId?, tokenFile, email?, bug }. The token lives in a file, never in env. */
export async function fileBugFromInput(input: unknown, fetcher: Fetcher = defaultFetcher): Promise<FiledBug> {
  const i = asRecord(input);
  const tracker = asString(i.tracker);
  const tokenFile = asString(i.tokenFile);
  if (!tokenFile) throw new Error('tokenFile is required: the path to a file holding the tracker token');
  const token = readFileSync(tokenFile, 'utf8').trim();
  const auth = { token, email: asString(i.email) || undefined };
  const b = asRecord(i.bug);
  const strings = (v: unknown) => asArray(v).filter((x): x is string => typeof x === 'string');
  const bug: BugReport = {
    flow: asString(b.flow),
    title: asString(b.title),
    repro_steps: strings(b.repro_steps),
    expected: asString(b.expected),
    actual: asString(b.actual),
    evidence_links: strings(b.evidence_links),
  };
  if (!bug.title || !bug.flow) throw new Error('bug needs a flow and a title');
  let target: BugTarget;
  if (tracker === 'jira') target = { tracker, site: asString(i.site), project: asString(i.project), auth };
  else if (tracker === 'linear') target = { tracker, teamId: asString(i.teamId), auth };
  else throw new Error('tracker must be jira or linear');
  return fileBug(fetcher, target, bug);
}
