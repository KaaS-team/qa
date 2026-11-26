/**
 * File to Jira or File to Linear: the ticket the Q6 filing code would send for this issue, and whether it
 * can go for real. The dashboard is read only, so this page never sends anything. With no tracker
 * configured it is a dry run; with one configured it hands over the input file and the one command that
 * files it, which skips duplicates by fingerprint.
 *
 * Trackers are named in .kaas-qa/trackers.json. The token stays in the file tokenFile points at; this page
 * checks that the file exists and never reads it.
 */
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { STATE_DIR } from '../../runner/run.ts';
import type { Store } from '../data.ts';
import { attention, button, empty, html, pageHeader, type Html } from '../html.ts';
import { card, type Page } from '../layout.ts';
import { issueView, ticketFor } from './issues-model.ts';
import { severityChip } from './issues-list.ts';

export type Tracker = 'jira' | 'linear';
export const TRACKERS: Record<Tracker, string> = { jira: 'Jira', linear: 'Linear' };

export interface TrackerConfig {
  tracker: Tracker;
  /** Every field the filing code needs is present and the token file exists. */
  ready: boolean;
  /** What is missing, in plain words, when not ready. */
  missing: string[];
  /** The input for `kaas-qa file-bug`, minus the bug. Holds the token file path, never the token. */
  input: Record<string, string>;
  where: string;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export function trackerConfig(root: string, tracker: Tracker): TrackerConfig {
  const rel = join(STATE_DIR, 'trackers.json');
  let all: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(root, rel), 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) all = parsed as Record<string, unknown>;
  } catch {
    all = {};
  }
  const raw = all[tracker];
  const c = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const fields = tracker === 'jira' ? ['site', 'project', 'tokenFile'] : ['teamId', 'tokenFile'];
  const input: Record<string, string> = { tracker };
  for (const f of [...fields, ...(tracker === 'jira' ? ['email'] : [])]) if (str(c[f])) input[f] = str(c[f]);
  const absent = fields.filter((f) => !input[f]);
  const list = absent.length > 1 ? `${absent.slice(0, -1).join(', ')} and ${absent[absent.length - 1]}` : (absent[0] ?? '');
  const missing = absent.length ? [`${list} in ${rel}`] : [];
  const token = input.tokenFile;
  if (token && !existsSync(isAbsolute(token) ? token : join(root, token))) missing.push(`the key file ${token}`);
  return { tracker, ready: missing.length === 0, missing, input, where: rel };
}

export function fileIssuePage(store: Store, id: string, to: string): Page | undefined {
  const issue = store.issues().find((x) => x.id === id);
  if (!issue) return undefined;
  const crumbs = [{ label: 'Issues', href: '/issues' }, { label: issue.id, href: `/issues/${encodeURIComponent(issue.id)}` }, { label: 'File' }];
  if (to !== 'jira' && to !== 'linear') {
    return {
      title: 'Pick a tracker',
      section: '/issues',
      crumbs,
      status: 400,
      body: html`${pageHeader('Pick a tracker', 'Issues can be filed to Jira or Linear.')}
${empty('That tracker is not supported', 'Choose Jira or Linear.', { label: 'File to Jira', href: `/issues/${encodeURIComponent(issue.id)}/file?to=jira`, variant: 'primary' })}`,
    };
  }
  const name = TRACKERS[to];
  const v = issueView(store, issue);
  const t = ticketFor(v);
  const cfg = trackerConfig(store.root, to);
  const input = { ...cfg.input, bug: t.bug };
  const target = to === 'jira' ? (cfg.input.project ? `project ${cfg.input.project}` : 'a Jira project') : cfg.input.teamId ? `team ${cfg.input.teamId}` : 'a Linear team';

  const state: Html = cfg.ready
    ? attention(`Ready to file to ${name}`, `Save the input below as issue.json and run the command. It files one ${to === 'jira' ? 'Bug' : 'issue'} in ${target}, or links the open one with the same fingerprint.`, 'pass')
    : attention('Dry run. Nothing was sent.', `${name} is not set up yet. This is the ticket that would be filed. Add ${cfg.missing.join(', ')} to file it for real.`, 'info');

  const other: Tracker = to === 'jira' ? 'linear' : 'jira';
  const actions = html`${button({ label: 'Back to issue', href: `/issues/${encodeURIComponent(issue.id)}` })}${button({ label: `File to ${TRACKERS[other]} instead`, href: `/issues/${encodeURIComponent(issue.id)}/file?to=${other}`, variant: 'ghost' })}`;

  const facts = html`<dl class="ui-card-body dash-facts">
<dt>Tracker</dt><dd>${name}${cfg.ready ? '' : ' (dry run)'}</dd>
<dt>Goes to</dt><dd>${to === 'jira' && cfg.input.site ? html`<span class="ui-mono">${cfg.input.site}</span>, ` : ''}${target}</dd>
<dt>Title</dt><dd>${t.bug.title}</dd>
<dt>Severity</dt><dd>${severityChip(v.severity)}</dd>
${to === 'jira' ? html`<dt>Type</dt><dd>Bug, labelled kaas-qa</dd>` : ''}
<dt>Duplicates</dt><dd>Skipped. An open ticket with fingerprint <span class="ui-mono">${t.fingerprint}</span> is linked instead.</dd>
</dl>`;

  const howTo = cfg.ready
    ? card(
        'File it',
        html`<div class="ui-card-body ui-stack" data-gap="sm">
<p>Run this from the repository root:</p>
<pre class="dash-code" tabindex="0" aria-label="Command">npx kaas-qa file-bug issue.json</pre>
<p class="ui-muted">The key is read from <span class="ui-mono">${cfg.input.tokenFile ?? ''}</span> at that moment. It is never shown here.</p>
</div>`,
      )
    : card(
        `Set up ${name}`,
        html`<div class="ui-card-body ui-stack" data-gap="sm">
<p>Add this to <span class="ui-mono">${cfg.where}</span>, with the API key in its own file:</p>
<pre class="dash-code" tabindex="0" aria-label="${name} settings">${JSON.stringify({ [to]: to === 'jira' ? { site: 'https://your-team.atlassian.net', project: 'SHOP', email: 'you@example.com', tokenFile: '.kaas-qa/jira.key' } : { teamId: 'your-team-id', tokenFile: '.kaas-qa/linear.key' } }, null, 2)}</pre>
<p class="ui-muted">Keep the key file out of git.</p>
</div>`,
      );

  return {
    title: `File to ${name}`,
    section: '/issues',
    crumbs,
    body: html`${pageHeader(`File to ${name}`, html`<span class="ui-mono">${issue.id}</span> · ${issue.title}`, actions)}
${state}
<div class="dash-detail">
<div class="ui-stack">
${card('Ticket preview', html`<pre class="ui-card-body dash-code dash-ticket" tabindex="0" aria-label="Ticket description">${t.body}</pre>`)}
${cfg.ready ? card('Input file', html`<pre class="ui-card-body dash-code" tabindex="0" aria-label="issue.json">${JSON.stringify(input, null, 2)}</pre>`) : ''}
</div>
<div class="ui-stack">
${card('Summary', facts)}
${howTo}
</div>
</div>`,
  };
}
