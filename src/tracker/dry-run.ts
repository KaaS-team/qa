/**
 * Tracker dry run: build the issue `file-bug` would file, with no network call and no token read.
 * The title, body and fingerprint come from the same code that files for real, so what it prints
 * is what lands in Jira or Linear.
 */
import { bugBody, fingerprint, type BugReport } from '../integrations/bugs.ts';
import { asArray, asRecord, asString } from '../integrations/http.ts';

export interface PlannedIssue {
  tracker: 'jira' | 'linear';
  /** Jira project key or Linear team id. */
  destination: string;
  title: string;
  labels: string[];
  body: string;
  fingerprint: string;
}

/** Reads the same input file as `file-bug` and returns the issue it would file. */
export function planIssue(input: unknown): PlannedIssue {
  const i = asRecord(input);
  const tracker = asString(i.tracker);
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
  let destination: string;
  if (tracker === 'jira') destination = asString(i.project);
  else if (tracker === 'linear') destination = asString(i.teamId);
  else throw new Error('tracker must be jira or linear');
  if (!destination) throw new Error(tracker === 'jira' ? 'jira needs a project' : 'linear needs a teamId');
  const fp = fingerprint(bug);
  return { tracker, destination, title: bug.title, labels: tracker === 'jira' ? ['kaas-qa'] : [], body: bugBody(bug, fp), fingerprint: fp };
}

/** Plain text for the terminal. */
export function renderPlan(p: PlannedIssue): string {
  const where = p.tracker === 'jira' ? `Jira project ${p.destination}` : `Linear team ${p.destination}`;
  return [
    `Dry run: would file to ${where}, unless an open issue has fingerprint ${p.fingerprint}.`,
    `Title: ${p.title}`,
    ...(p.labels.length ? [`Labels: ${p.labels.join(', ')}`] : []),
    '',
    p.body,
  ].join('\n');
}
