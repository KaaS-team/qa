/**
 * Routes for the case pages. GET serves the list, a case, the New test page and the case stylesheet.
 * POST is the only write the dashboard takes: saving a new test to qa/ and starting a run of one case.
 * A POST must come from the dashboard's own pages (same origin), be a small urlencoded form, and only
 * ever writes qa/<id>.qa.md for an id the test contract allows. Both POSTs answer with a redirect, so
 * reloading the next page never repeats the write.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startRun as startJob } from '../mcp/jobs.ts';
import { ToolInputError } from '../mcp/types.ts';
import { setWorkspace } from '../mcp/workspace.ts';
import type { Store } from './data.ts';
import { page, type Counts, type Page } from './layout.ts';
import { checkDraft, composeMarkdown, draftId, readDraft, readFilters, TEST_DIR } from './pages/case-data.ts';
import { newTestPage } from './pages/case-new.ts';
import { CASES_CSS } from './pages/case-ui.ts';
import { casePage, casesPage } from './pages/cases.ts';
import type { Reply } from './server.ts';

/** Case pages carry forms, so they allow posting back to this origin and nowhere else. */
export const CASE_CSP = "default-src 'none'; style-src 'self'; img-src 'self'; media-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

export const MAX_FORM_BYTES = 64 * 1024;

export interface CaseDeps {
  /** Starts a run of one test against a URL and returns its id. Tests pass a fake. */
  startRun(root: string, url: string, testId: string): Promise<{ id: string }>;
}

export const defaultCaseDeps: CaseDeps = {
  async startRun(root, url, testId) {
    setWorkspace(root);
    const run = await startJob({ url, tests: [testId] });
    return { id: run.id };
  },
};

const htmlReply = (p: Page, counts: Counts): Reply => ({
  status: p.status ?? 200,
  type: 'text/html; charset=utf-8',
  body: page(p, counts),
  headers: { 'content-security-policy': CASE_CSP },
});

const redirect = (to: string): Reply => ({ status: 303, type: 'text/plain; charset=utf-8', body: `See ${to}`, headers: { location: to } });

/** GET under /cases and the case stylesheet. Undefined means not found. */
export function casesGet(store: Store, parts: string[], q: URLSearchParams, counts: Counts): Reply | undefined {
  if (parts[0] === '_ui' && parts[1] === 'cases.css' && parts.length === 2) return { status: 200, type: 'text/css; charset=utf-8', body: CASES_CSS };
  if (parts[0] !== 'cases') return undefined;
  if (parts.length === 1) return htmlReply(casesPage(store, readFilters(q)), counts);
  if (parts.length === 2 && parts[1] === 'new') return htmlReply(newTestPage(store), counts);
  if (parts.length === 2) {
    const p = casePage(store, parts[1] as string, { saved: q.get('saved') === '1' });
    return p ? htmlReply(p, counts) : undefined;
  }
  return undefined;
}

/** True when a POST path is one of ours, so the server reads the body and calls casesPost. */
export const isCasesPost = (parts: string[]): boolean =>
  parts[0] === 'cases' && ((parts.length === 2 && parts[1] === 'new') || (parts.length === 3 && parts[2] === 'run' && parts[1] !== 'new'));

export interface PostRequest {
  parts: string[];
  body: string;
  headers: Record<string, string | string[] | undefined>;
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';

/**
 * Refuses a form posted from another site. Browsers send Sec-Fetch-Site, which a page cannot forge, so
 * it decides when present. The pages send no referrer, so a browser's Origin on our own forms is "null";
 * without Sec-Fetch-Site an Origin must name this host. A client that sends neither is not a browser.
 */
function sameOrigin(h: PostRequest['headers']): boolean {
  const site = one(h['sec-fetch-site']);
  if (site) return site === 'same-origin';
  const origin = one(h['origin']);
  if (!origin) return true;
  try {
    return new URL(origin).host === one(h['host']);
  } catch {
    return false;
  }
}

const plain = (status: number, body: string): Reply => ({ status, type: 'text/plain; charset=utf-8', body });

export async function casesPost(store: Store, r: PostRequest, counts: Counts, deps: CaseDeps = defaultCaseDeps, log: (l: string) => void = () => {}): Promise<Reply> {
  if (!sameOrigin(r.headers)) return plain(403, 'This form can only be sent from the dashboard itself.');
  if (!/^application\/x-www-form-urlencoded\b/.test(one(r.headers['content-type']))) return plain(415, 'Send the form as application/x-www-form-urlencoded.');
  if (Buffer.byteLength(r.body) > MAX_FORM_BYTES) return plain(413, 'The form is too large.');
  const form = new URLSearchParams(r.body);

  if (r.parts[1] === 'new') {
    const draft = readDraft(form);
    const intent = form.get('intent') === 'save' ? 'save' : 'preview';
    const errors = intent === 'save' ? checkDraft(draft, store.root, new Set(store.tests().map((t) => t.id))) : {};
    if (intent === 'preview' || Object.keys(errors).length) {
      const p = newTestPage(store, { draft, errors, previewed: true });
      return htmlReply(p, counts);
    }
    const id = draftId(draft);
    try {
      const dir = join(store.root, TEST_DIR);
      mkdirSync(dir, { recursive: true });
      // wx: never replace a file that appeared since the check.
      writeFileSync(join(dir, `${id}.qa.md`), composeMarkdown(draft), { flag: 'wx' });
    } catch (e) {
      log(`dashboard: save ${id}: ${e instanceof Error ? e.message : String(e)}`);
      const exists = (e as NodeJS.ErrnoException).code === 'EEXIST';
      return htmlReply(
        newTestPage(store, exists ? { draft, previewed: true, errors: { id: `A test called ${id} already exists. Pick another id.` } } : { draft, previewed: true, failure: 'The file could not be written to qa/. Check that the folder is writable, then try again.' }),
        counts,
      );
    }
    return redirect(`/cases/${encodeURIComponent(id)}?saved=1`);
  }

  const id = r.parts[1] as string;
  const url = (form.get('url') ?? '').trim();
  const base = casePage(store, id);
  if (!base) return plain(404, 'Case not found.');
  const failWith = (message: string) => htmlReply(casePage(store, id, { runError: message, url }) as Page, counts);
  if (!store.tests().some((t) => t.id === id)) return failWith('This case has no test file in qa/, so it cannot run.');
  if (!/^https?:\/\/[^\s/]+/.test(url)) return failWith('Enter the address of your app, starting with http:// or https://.');
  try {
    const run = await deps.startRun(store.root, url, id);
    return redirect(`/runs/${encodeURIComponent(run.id)}`);
  } catch (e) {
    log(`dashboard: run ${id}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    return failWith(e instanceof ToolInputError ? e.message : 'The run could not start. Check the dashboard log, then try again.');
  }
}
