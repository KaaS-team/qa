/**
 * The dashboard server: node:http, server-rendered pages, no client script.
 * It binds to loopback by default, serves only the ui CSS and files an evidence bundle names,
 * and answers errors with plain words while the detail goes to the operator log.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EeGuard } from '../ee/guard.ts';
import { apiRules, isApiPath, routeApi, sendApi } from './api/index.ts';
import { createStore, inside, type Store } from './data.ts';
import { empty, html, pageHeader } from './html.ts';
import { page, type Counts, type Page } from './layout.ts';
import { auditPage, rolesPage, usersPage } from './pages/admin.ts';
import { issuePage, issuesPage } from './pages/cases.ts';
import { coveragePage } from './pages/coverage.ts';
import { captionsVtt, evidencePage } from './pages/evidence.ts';
import { overviewPage, runPage, runsPage } from './pages/runs.ts';
import { prCount, routeIssues } from './routes-issues.ts';
import { casesGet, casesPost, defaultCaseDeps, isCasesPost, MAX_FORM_BYTES, type CaseDeps } from './routes-cases.ts';
import { mapPage } from './pages/map-page.ts';
import { scheduleDetailPage, scheduleNewPage, schedulesListPage } from './pages/schedules-page.ts';
import { routePost } from './pages/setup-post.ts';
import { setupAppPage, setupEnvironmentsPage, setupInboxPage, setupLoginsPage, setupPage } from './pages/setup-pages.ts';

// tsc emits only .js into dist/, so a built copy reads the CSS from the source tree beside it.
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const ASSETS = existsSync(here('./dashboard.css')) ? here('./') : here('../../src/dashboard/');
const CSS_DIR = join(ASSETS, 'vendor', 'ui');
const OWN_CSS = join(ASSETS, 'dashboard.css');
const CSS_FILES = new Set(['ui.css', 'tokens.css', 'base.css', 'shell.css', 'table.css', 'controls.css', 'chip.css', 'log.css', 'timeline.css']);

const TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.webm': 'video/webm',
  '.zip': 'application/zip',
  '.html': 'text/plain; charset=utf-8',
  '.json': 'application/json',
};

const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy': "default-src 'none'; style-src 'self'; img-src 'self'; media-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

const FORM_CSP = (SECURITY_HEADERS['content-security-policy'] as string).replace("form-action 'none'", "form-action 'self'");

export interface Reply {
  status: number;
  type: string;
  body: string | Buffer;
  /** Extra or replacing response headers, such as a redirect location. */
  headers?: Record<string, string>;
}

function notFound(counts: Counts, what = 'Page'): Reply {
  const p: Page = {
    title: 'Not found',
    section: '',
    crumbs: [{ label: 'Not found' }],
    body: html`${pageHeader(`${what} not found`, 'It may have been removed, or the link is wrong.')}${empty('Nothing here', undefined, { label: 'Go to the overview', href: '/' })}`,
  };
  return { status: 404, type: 'text/html; charset=utf-8', body: page(p, counts) };
}

export function counts(store: Store): Counts {
  return {
    runs: store.runs().length,
    cases: new Set([...store.tests().map((t) => t.id), ...store.runs().flatMap((r) => r.cases.map((c) => c.test_id))]).size,
    openIssues: store.issues().filter((i) => i.status === 'open').length,
    prs: prCount(store),
  };
}

/** Serves a file only when the case's evidence bundle names it and it sits inside the workspace. */
function evidenceFile(store: Store, q: URLSearchParams): Reply | undefined {
  const run = q.get('run') ?? '';
  const test = q.get('test') ?? '';
  const path = q.get('path') ?? '';
  let found;
  try {
    found = store.evidence(run, test);
  } catch {
    return undefined;
  }
  if (!found) return undefined;
  const named = new Set<string>();
  const b = found.bundle;
  if (b.trace_path) named.add(b.trace_path);
  if (b.video_path) named.add(b.video_path);
  for (const s of b.steps) if (s.screenshot_path) named.add(s.screenshot_path);
  if (!named.has(path)) return undefined;
  const abs = normalize(join(found.base, path));
  if (!inside(store.root, abs) || !existsSync(abs) || !statSync(abs).isFile()) return undefined;
  return { status: 200, type: TYPES[extname(abs).toLowerCase()] ?? 'application/octet-stream', body: readFileSync(abs) };
}

/** Routes one GET. Pure over the store, so tests call it without a socket. */
export function route(store: Store, method: string, rawUrl: string): Reply {
  const url = new URL(rawUrl, 'http://dashboard.invalid');
  let parts: string[];
  try {
    parts = url.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
  } catch {
    parts = ['', ''];
  }
  if (method !== 'GET' && method !== 'HEAD') return { status: 405, type: 'text/plain; charset=utf-8', body: 'This dashboard is read only.' };

  const cases = parts[0] === 'cases' || (parts[0] === '_ui' && parts[1] === 'cases.css') ? casesGet(store, parts, url.searchParams, counts(store)) : undefined;
  if (cases) return cases;
  if (parts[0] === '_ui' && parts.length === 2) {
    const name = parts[1] as string;
    if (name === 'dashboard.css') return { status: 200, type: 'text/css; charset=utf-8', body: readFileSync(OWN_CSS) };
    if (CSS_FILES.has(name)) return { status: 200, type: 'text/css; charset=utf-8', body: readFileSync(join(CSS_DIR, name)) };
    return { status: 404, type: 'text/plain; charset=utf-8', body: 'Not found.' };
  }
  if (parts[0] === 'files' && parts.length === 1) {
    return evidenceFile(store, url.searchParams) ?? { status: 404, type: 'text/plain; charset=utf-8', body: 'Not found.' };
  }

  if (parts[0] === 'runs' && parts[2] === 'cases' && parts[4] === 'captions.vtt' && parts.length === 5) {
    let bundle;
    try {
      bundle = store.evidence(parts[1] as string, parts[3] as string)?.bundle;
    } catch {
      bundle = undefined;
    }
    return bundle ? { status: 200, type: 'text/vtt; charset=utf-8', body: captionsVtt(bundle) } : { status: 404, type: 'text/plain; charset=utf-8', body: 'Not found.' };
  }

  const c = counts(store);
  const q = (k: string) => url.searchParams.get(k) ?? '';
  let p: Page | undefined;
  const [a, b, x, d] = parts;
  // Issues and pull requests (C4) answer first; null means theirs but not found.
  const mine = routeIssues(store, parts, url.searchParams);
  if (mine === null) return notFound(c);
  if (mine) p = mine;
  else if (parts.length === 0) p = overviewPage(store);
  else if (a === 'runs' && parts.length === 1) p = runsPage(store, q('status'));
  else if (a === 'runs' && parts.length === 2) p = runPage(store, b as string);
  else if (a === 'runs' && x === 'cases' && parts.length === 4) p = evidencePage(store, b as string, d as string, { step: q('step'), tab: q('tab'), view: q('view') });
  else if (a === 'issues' && parts.length === 1) p = issuesPage(store, q('status'));
  else if (a === 'issues' && parts.length === 2) p = issuePage(store, b as string);
  else if (a === 'coverage' && parts.length === 1) p = coveragePage(store);
  else if (a === 'schedules' && parts.length === 1) p = schedulesListPage(store, q);
  else if (a === 'schedules' && b === 'new' && parts.length === 2) p = scheduleNewPage(store);
  else if (a === 'schedules' && parts.length === 2) p = scheduleDetailPage(store, b as string, q);
  else if (a === 'setup' && parts.length === 1) p = setupPage(store, q);
  else if (a === 'setup' && b === 'app' && parts.length === 2) p = setupAppPage(store, q);
  else if (a === 'setup' && b === 'environments' && parts.length === 2) p = setupEnvironmentsPage(store, q);
  else if (a === 'setup' && b === 'logins' && parts.length === 2) p = setupLoginsPage(store, q);
  else if (a === 'setup' && b === 'inbox' && parts.length === 2) p = setupInboxPage(store, q);
  else if (a === 'map' && parts.length === 1) p = mapPage(store, q('show'));
  else if (a === 'admin' && b === 'users' && parts.length === 2) p = usersPage(store);
  else if (a === 'admin' && b === 'roles' && parts.length === 2) p = rolesPage();
  else if (a === 'admin' && b === 'audit' && parts.length === 2) p = auditPage(store, q('outcome'));
  if (!p) return notFound(c);
  return { status: p.status ?? 200, type: 'text/html; charset=utf-8', body: page(p, c) };
}

export interface DashboardOptions {
  root: string;
  port: number;
  host?: string;
  /** Operator log. Error detail goes here, never to the page. */
  log?: (line: string) => void;
  /** How Run now starts a run. Tests pass a fake. */
  caseDeps?: CaseDeps;
  /** Enterprise guard (src/ee). Without it the dashboard is the local, loopback single-user one. */
  guard?: EeGuard;
}

/** Most a setup or schedule form can send. */
const MAX_FORM = 64 * 1024;

/** A POST to a setup or schedule form: read the body, then answer with a redirect or the form again. */
function handlePost(store: Store, req: IncomingMessage, res: ServerResponse, log: (line: string) => void, hosts: string[]): void {
  const chunks: Buffer[] = [];
  let size = 0;
  let over = false;
  const send = (status: number, headers: Record<string, string>, body?: string) => {
    res.writeHead(status, { ...SECURITY_HEADERS, 'content-security-policy': FORM_CSP, ...headers });
    res.end(body);
  };
  req.on('data', (c: Buffer) => {
    size += c.length;
    if (size > MAX_FORM) over = true;
    else chunks.push(c);
  });
  req.on('end', () => {
    try {
      if (over) return send(413, { 'content-type': 'text/plain; charset=utf-8' }, 'This form is too large. Nothing was saved.');
      const r = routePost(store, { url: req.url ?? '/', body: Buffer.concat(chunks).toString('utf8'), headers: req.headers, hosts });
      if (r.status === 303) return send(303, { location: r.location });
      send(r.status, { 'content-type': 'text/html; charset=utf-8' }, page(r.page, counts(store)));
    } catch (e) {
      log(`dashboard: POST ${req.url}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
      send(500, { 'content-type': 'text/plain; charset=utf-8' }, 'Something went wrong saving this form. Nothing was changed. Check the dashboard log.');
    }
  });
}

/** The path parts of a request URL, or undefined when it does not decode. */
function pathParts(rawUrl: string): string[] | undefined {
  try {
    return new URL(rawUrl, 'http://dashboard.invalid').pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
  } catch {
    return undefined;
  }
}

/**
 * Reads a request body up to `limit` bytes. Past that it keeps reading without storing, so the client
 * still gets its 413, and resolves undefined.
 */
function readBody(req: IncomingMessage, limit: number): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size <= limit) chunks.push(c);
    });
    req.on('end', () => resolve(size > limit ? undefined : Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export function handler(store: Store, log: (line: string) => void, deps: CaseDeps = defaultCaseDeps, hosts: string[] = [], guard?: EeGuard) {
  const send = (req: IncomingMessage, res: ServerResponse, reply: Reply) => {
    const forms = /^\/(setup|schedules)(\/|\?|$)/.test(req.url ?? '');
    res.writeHead(reply.status, { ...SECURITY_HEADERS, ...(forms ? { 'content-security-policy': FORM_CSP } : {}), 'content-type': reply.type, ...reply.headers });
    res.end(req.method === 'HEAD' ? undefined : reply.body);
  };
  const failed = (req: IncomingMessage, e: unknown): Reply => {
    log(`dashboard: ${req.method} ${req.url}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    return { status: 500, type: 'text/plain; charset=utf-8', body: 'Something went wrong showing this page. Try again, or check the dashboard log.' };
  };
  const inner = (req: IncomingMessage, res: ServerResponse): void => {
    const parts = req.method === 'POST' ? pathParts(req.url ?? '/') : undefined;
    if (parts && isCasesPost(parts)) {
      readBody(req, MAX_FORM_BYTES)
        .then((body) =>
          body === undefined
            ? { status: 413, type: 'text/plain; charset=utf-8', body: 'The form is too large.' }
            : casesPost(store, { parts, body, headers: req.headers }, counts(store), deps, log),
        )
        .catch((e: unknown) => failed(req, e))
        .then((reply) => send(req, res, reply));
      return;
    }
    if (req.method === 'POST') return handlePost(store, req, res, log, hosts);
    let reply: Reply;
    try {
      reply = route(store, req.method ?? 'GET', req.url ?? '/');
    } catch (e) {
      reply = failed(req, e);
    }
    send(req, res, reply);
  };
  // /api/v1 answers JSON from route files; each route's scope is the action the guard asks for.
  const api = (req: IncomingMessage, res: ServerResponse): void => {
    routeApi(store, req.method ?? 'GET', req.url ?? '/')
      .catch((e: unknown) => {
        failed(req, e);
        return { status: 500, body: { error: 'Something went wrong. Check the dashboard log.' } };
      })
      .then((reply) => sendApi(req, res, reply));
  };
  const isApi = (req: IncomingMessage): boolean => {
    try {
      return isApiPath(new URL(req.url ?? '/', 'http://x.invalid').pathname);
    } catch {
      return false;
    }
  };
  // With the enterprise guard on, every request is authenticated and authorized before any route runs.
  if (!guard) return (req: IncomingMessage, res: ServerResponse): void => (isApi(req) ? api(req, res) : inner(req, res));
  return (req: IncomingMessage, res: ServerResponse): void => {
    const toApi = isApi(req);
    (toApi ? apiRules().then((rules) => guard.dashboard(req, res, rules)) : guard.dashboard(req, res))
      .then((ok) => {
        if (ok) (toApi ? api : inner)(req, res);
      })
      .catch((e: unknown) => send(req, res, failed(req, e)));
  };
}

export function startDashboard(o: DashboardOptions): Promise<Server> {
  const store = createStore(o.root);
  const server = createServer(handler(store, o.log ?? ((l) => process.stderr.write(`${l}\n`)), o.caseDeps, o.host ? [o.host] : [], o.guard));
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.port, o.host ?? '127.0.0.1', () => resolve(server));
  });
}
