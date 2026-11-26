/**
 * The dashboard's only writes: setup steps and schedules. A post must come from a dashboard page:
 * the Host is a name the dashboard serves on (so a rebound DNS name cannot reach it), the Origin, when
 * the browser sends one, matches that host, and the form token matches this workspace.
 */
import type { Store } from '../data.ts';
import { empty, html, pageHeader } from '../html.ts';
import type { Page } from '../layout.ts';
import { postSchedule, postScheduleAction } from './schedules-page.ts';
import { readSetup } from './setup-config.ts';
import { parseForm, tokenOk } from './setup-form.ts';
import {
  postRemoveEnvironment,
  postRemoveInbox,
  postRemoveLogin,
  postSetupApp,
  postSetupEnvironment,
  postSetupInbox,
  postSetupLogin,
  setupPage,
  type PostResult,
} from './setup-pages.ts';

export const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]', '::1'];

export type PostReply = { status: 303; location: string } | { status: 400 | 403 | 404 | 405 | 415; page: Page };

/** A refused post, as a whole page so the viewer can find their way back. */
function refused(status: 403 | 404 | 405 | 415, title: string, body: string, back = '/setup'): PostReply {
  return {
    status,
    page: {
      title,
      section: '',
      crumbs: [{ label: title }],
      status,
      body: html`${pageHeader(title, body)}${empty('Nothing was saved', undefined, { label: 'Go back', href: back })}`,
    },
  };
}

export interface PostRequest {
  url: string;
  body: string;
  headers: Record<string, string | string[] | undefined>;
  /** Host names this dashboard answers to, besides loopback. */
  hosts?: string[];
}

const header = (h: PostRequest['headers'], k: string): string => {
  const v = h[k];
  return Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
};

function hostName(hostHeader: string): string {
  if (hostHeader.startsWith('[')) return hostHeader.slice(0, hostHeader.indexOf(']') + 1);
  return hostHeader.split(':')[0] ?? '';
}

/** True when the request plainly comes from a page this dashboard served. */
export function sameSite(req: PostRequest): boolean {
  const host = header(req.headers, 'host');
  const allowed = new Set([...LOOPBACK, ...(req.hosts ?? [])].map((h) => h.toLowerCase()));
  if (!host || !allowed.has(hostName(host).toLowerCase())) return false;
  const origin = header(req.headers, 'origin');
  const site = header(req.headers, 'sec-fetch-site');
  if (site && site !== 'same-origin') return false;
  // The dashboard sends Referrer-Policy: no-referrer, so browsers post with Origin: null. Then the
  // browser's own Sec-Fetch-Site is the proof, and without it the post is refused.
  if (origin === 'null') return site === 'same-origin';
  if (origin) {
    try {
      return new URL(origin).host.toLowerCase() === host.toLowerCase();
    } catch {
      return false;
    }
  }
  return true;
}

const done = (r: PostResult | undefined): PostReply | undefined =>
  r === undefined ? undefined : 'redirect' in r ? { status: 303, location: r.redirect } : { status: 400, page: r.page };

export function routePost(store: Store, req: PostRequest, now: Date = new Date()): PostReply {
  const url = new URL(req.url, 'http://dashboard.invalid');
  let parts: string[];
  try {
    parts = url.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
  } catch {
    return refused(404, 'Page not found', 'The link is wrong.');
  }
  const [a, b, c] = parts;
  const writable = (a === 'setup' && parts.length >= 2) || (a === 'schedules' && parts.length <= 3);
  const back = a === 'schedules' ? '/schedules' : '/setup';
  if (!writable) return refused(405, 'This page is read only', 'Only setup and schedules can be changed from the dashboard.', '/');
  if (!sameSite(req)) return refused(403, 'Form not accepted', 'This form was not sent from a dashboard page. Open the dashboard and try again.', back);
  const type = header(req.headers, 'content-type').split(';')[0]?.trim().toLowerCase();
  if (type !== 'application/x-www-form-urlencoded') return refused(415, 'Form not accepted', 'Send the form from the dashboard page.', back);
  const f = parseForm(req.body);
  if (!tokenOk(store, f.get('_token'))) return refused(403, 'This form has expired', 'The dashboard restarted since the page loaded. Reload the page and try again.', back);

  // A config file that cannot be read is never overwritten: show the setup page with the error.
  if (a === 'setup' && readSetup(store.root).error) return { status: 400, page: { ...setupPage(store), status: 400 } };
  let r: PostReply | undefined;
  if (a === 'setup' && b === 'app' && parts.length === 2) r = done(postSetupApp(store, f));
  else if (a === 'setup' && b === 'environments' && parts.length === 2) r = done(postSetupEnvironment(store, f));
  else if (a === 'setup' && b === 'environments' && parts[3] === 'remove' && parts.length === 4) r = done(postRemoveEnvironment(store, c as string));
  else if (a === 'setup' && b === 'logins' && parts.length === 2) r = done(postSetupLogin(store, f));
  else if (a === 'setup' && b === 'logins' && parts[3] === 'remove' && parts.length === 4) r = done(postRemoveLogin(store, c as string));
  else if (a === 'setup' && b === 'inbox' && parts.length === 2) r = done(postSetupInbox(store, f));
  else if (a === 'setup' && b === 'inbox' && c === 'remove' && parts.length === 3) r = done(postRemoveInbox(store));
  else if (a === 'schedules' && parts.length === 1) r = done(postSchedule(store, f, now));
  else if (a === 'schedules' && parts.length === 3) r = done(postScheduleAction(store, b as string, c as string, f.get('_back')));
  return r ?? refused(404, 'Not found', 'There is nothing to change at this address. It may have been removed.', back);
}
