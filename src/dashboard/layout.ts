/** Page frame, navigation and the small formatters every page shares. */
import { html, shell, type Child, type Crumb, type Html, type NavGroup } from './html.ts';

export const BRAND = 'kaas-qa';

export interface Counts {
  runs: number;
  cases: number;
  openIssues: number;
  /** Pull requests with a verdict. */
  prs?: number;
}

export function nav(c: Counts): NavGroup[] {
  return [
    {
      items: [
        { label: 'Overview', href: '/' },
        { label: 'Runs', href: '/runs', count: c.runs },
        { label: 'Cases', href: '/cases', count: c.cases },
        { label: 'Issues', href: '/issues', count: c.openIssues },
        { label: 'Pull requests', href: '/prs', count: c.prs },
        { label: 'Coverage', href: '/coverage' },
        { label: 'App map', href: '/map' },
        { label: 'Schedules', href: '/schedules' },
      ],
    },
    {
      heading: 'Project',
      items: [{ label: 'Setup', href: '/setup' }],
    },
    {
      heading: 'Admin',
      items: [
        { label: 'Users', href: '/admin/users' },
        { label: 'Roles', href: '/admin/roles' },
        { label: 'Audit log', href: '/admin/audit' },
      ],
    },
  ];
}

export interface Page {
  title: string;
  /** The nav href this page belongs under. */
  section: string;
  crumbs: Crumb[];
  body: Html;
  status?: number;
  /** Extra stylesheets under /_ui/ this page needs, after ui.css and dashboard.css. */
  styles?: string[];
}

export const page = (p: Page, counts: Counts): string =>
  shell({ title: p.title, brand: BRAND, current: p.section, nav: nav(counts), crumbs: p.crumbs, body: p.body, styles: p.styles }).value;

/** A row of links that filter a list. The current one carries aria-current. */
export function tabs(label: string, items: { label: string; href: string; current: boolean; count?: number }[]): Html {
  return html`<nav class="dash-tabs" aria-label="${label}"><ul>${items.map(
    (i) =>
      html`<li><a href="${i.href}"${i.current ? html` aria-current="page"` : ''}>${i.label}${i.count !== undefined ? html` <span class="ui-num ui-muted">${i.count}</span>` : ''}</a></li>`,
  )}</ul></nav>`;
}

export function card(title: string, body: Child, action?: Html): Html {
  return html`<section class="ui-card">
<div class="ui-card-header"><h2>${title}</h2>${action ?? ''}</div>
${body}
</section>`;
}

export const section = (title: string, body: Child): Html => html`<section class="ui-section"><h2>${title}</h2>${body}</section>`;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number) => String(n).padStart(2, '0');

/** "26 Nov 09:05" in UTC, so every viewer and every screenshot reads the same. */
export function when(iso: string | undefined): string {
  if (!iso) return '–';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '–';
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

export function clock(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

export function duration(ms: number | undefined | null): string {
  if (ms === undefined || ms === null) return '–';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  return `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`;
}

export function runDuration(started: string, ended?: string): number | undefined {
  if (!ended) return undefined;
  const ms = Date.parse(ended) - Date.parse(started);
  return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
}

export const percent = (n: number, of: number): string => (of ? `${Math.round((n / of) * 100)}%` : '–');

export const short = (sha: string): string => sha.slice(0, 7);

/** The case status a person reads, and the token that colours it. */
export function caseStatus(s: string): { label: string; status: 'pass' | 'fail' | 'wait' | 'info' | '' } {
  switch (s) {
    case 'passed':
      return { label: 'Passed', status: 'pass' };
    case 'failed':
      return { label: 'Failed', status: 'fail' };
    case 'error':
      return { label: 'Error', status: 'fail' };
    case 'running':
      return { label: 'Running', status: 'wait' };
    case 'queued':
      return { label: 'Queued', status: 'wait' };
    case 'skipped':
      return { label: 'Skipped', status: '' };
    default:
      return { label: 'Never run', status: '' };
  }
}

/** Builds a query string href from the current path and a set of params, dropping empty ones. */
export function hrefWith(path: string, params: Record<string, string | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  const s = q.toString();
  return s ? `${path}?${s}` : path;
}
