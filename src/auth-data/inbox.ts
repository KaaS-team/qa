// Inbox providers: read the latest email sent to an address and pull links out of it.

export interface Email {
  id: string;
  to: string[];
  from: string;
  subject: string;
  text: string;
  html: string;
  /** Unix time in milliseconds. */
  receivedAt: number;
}

export interface InboxProvider {
  /** The newest email sent to `to`, or undefined when none has arrived. */
  latest(to: string): Promise<Email | undefined>;
}

export type FetchFn = (url: string, init?: { headers?: Record<string, string> }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

export interface WaitOptions {
  timeoutMs?: number;
  intervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** Poll until an email arrives or the timeout passes. The error names no host. */
export async function waitForEmail(inbox: InboxProvider, to: string, opts: WaitOptions = {}): Promise<Email> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const deadline = now() + (opts.timeoutMs ?? 30_000);
  for (;;) {
    const mail = await inbox.latest(to);
    if (mail) return mail;
    if (now() >= deadline) throw new Error(`No email for ${to} arrived in time.`);
    await sleep(opts.intervalMs ?? 1000);
  }
}

/** Every http(s) link in the email, from the html anchors first, then the plain text. Order kept, duplicates dropped. */
export function extractLinks(mail: Pick<Email, 'text' | 'html'>): string[] {
  const found: string[] = [];
  for (const m of mail.html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) found.push(m[1] ?? '');
  for (const m of mail.text.matchAll(/https?:\/\/[^\s<>"')\]]+/g)) found.push(m[0]);
  const clean = found.map((l) => l.replace(/&amp;/g, '&').replace(/[.,;]+$/, '')).filter((l) => /^https?:\/\//i.test(l));
  return [...new Set(clean)];
}

const DEFAULT_LINK = /confirm|verify|activate|magic|login|sign-?in|token|reset/i;

/** The link a person would click: the first link that matches `pattern`. */
export function pickLink(mail: Email, pattern: RegExp = DEFAULT_LINK): string {
  const links = extractLinks(mail);
  const link = links.find((l) => pattern.test(l));
  if (!link) throw new Error('The email has no matching link.');
  return link;
}

/** Fake inbox for tests. Holds emails in memory. */
export class FakeInbox implements InboxProvider {
  readonly emails: Email[] = [];
  deliver(mail: Partial<Omit<Email, 'to'>> & { to: string | string[] }): Email {
    const full: Email = {
      id: mail.id ?? `fake-${this.emails.length + 1}`,
      to: Array.isArray(mail.to) ? mail.to : [mail.to],
      from: mail.from ?? 'noreply@example.test',
      subject: mail.subject ?? '',
      text: mail.text ?? '',
      html: mail.html ?? '',
      receivedAt: mail.receivedAt ?? this.emails.length,
    };
    this.emails.push(full);
    return full;
  }
  async latest(to: string): Promise<Email | undefined> {
    const want = to.toLowerCase();
    return this.emails
      .filter((e) => e.to.some((t) => t.toLowerCase() === want))
      .sort((a, b) => b.receivedAt - a.receivedAt)[0];
  }
}

export interface MailpitConfig {
  /** Base URL of mailpit, for example http://localhost:8025 (local or docker). */
  baseUrl: string;
  fetch?: FetchFn;
}

/** Mailpit (MIT) REST API: /api/v1/search and /api/v1/message/{id}. */
export class MailpitInbox implements InboxProvider {
  readonly #base: string;
  readonly #fetch: FetchFn;
  constructor(cfg: MailpitConfig) {
    this.#base = cfg.baseUrl.replace(/\/+$/, '');
    this.#fetch = cfg.fetch ?? (fetch as unknown as FetchFn);
  }
  async latest(to: string): Promise<Email | undefined> {
    const q = encodeURIComponent(`to:${to}`);
    const list = await this.#get(`/api/v1/search?query=${q}&limit=1`);
    const first = (list as { messages?: { ID: string }[] }).messages?.[0];
    if (!first) return undefined;
    const m = (await this.#get(`/api/v1/message/${encodeURIComponent(first.ID)}`)) as {
      ID: string;
      From?: { Address?: string };
      To?: { Address?: string }[];
      Subject?: string;
      Text?: string;
      HTML?: string;
      Date?: string;
    };
    return {
      id: m.ID,
      to: (m.To ?? []).map((a) => a.Address ?? ''),
      from: m.From?.Address ?? '',
      subject: m.Subject ?? '',
      text: m.Text ?? '',
      html: m.HTML ?? '',
      receivedAt: m.Date ? Date.parse(m.Date) : 0,
    };
  }
  async #get(path: string): Promise<unknown> {
    const res = await this.#fetch(this.#base + path);
    if (!res.ok) throw new Error(`The mail inbox answered with status ${res.status}.`);
    return res.json();
  }
}

export interface HttpInboxConfig {
  /** URL template. `{to}` is replaced with the url-encoded address. */
  url: string;
  headers?: Record<string, string>;
  fetch?: FetchFn;
}

/** Generic HTTP provider. The endpoint returns a JSON array of emails, or `{ emails: [...] }`, in the Email shape. */
export class HttpInbox implements InboxProvider {
  readonly #cfg: HttpInboxConfig;
  constructor(cfg: HttpInboxConfig) {
    this.#cfg = cfg;
  }
  async latest(to: string): Promise<Email | undefined> {
    const f = this.#cfg.fetch ?? (fetch as unknown as FetchFn);
    const res = await f(this.#cfg.url.replace('{to}', encodeURIComponent(to)), { headers: this.#cfg.headers ?? {} });
    if (!res.ok) throw new Error(`The mail inbox answered with status ${res.status}.`);
    const body = (await res.json()) as Email[] | { emails?: Email[] };
    const list = Array.isArray(body) ? body : (body.emails ?? []);
    return [...list].sort((a, b) => (b.receivedAt ?? 0) - (a.receivedAt ?? 0))[0];
  }
}

/** The env var that names a Mailpit inbox, for runs and for compiled specs. */
export const INBOX_ENV = 'KAAS_QA_MAILPIT_URL';

/** `header_ref` must start with this, so repo config cannot name any other variable of the machine. */
export const INBOX_KEY_PREFIX = 'KAAS_QA_INBOX_';
/** Set by whoever runs the tests, never read from the repo: the one origin an inbox access key may be sent to. */
export const INBOX_ORIGIN_ENV = 'KAAS_QA_INBOX_ORIGIN';

/** Why a `header_ref` is refused, or undefined when it is allowed. */
export function inboxKeyRefProblem(ref: string): string | undefined {
  if (ref.startsWith(INBOX_KEY_PREFIX) && ref !== INBOX_ORIGIN_ENV) return undefined;
  return `The inbox access key variable must start with ${INBOX_KEY_PREFIX} and not be ${INBOX_ORIGIN_ENV}.`;
}

/** Throws unless the operator allowed this inbox URL to receive the key. `{to}` must not be able to move the origin. */
function allowKeyFor(url: string, allowed: string | undefined): void {
  const origin = (u: string) => (URL.canParse(u) ? new URL(u).origin : undefined);
  const want = allowed ? origin(allowed) : undefined;
  if (!want || want === 'null' || ['a', 'b'].some((to) => origin(url.replace('{to}', to)) !== want)) {
    throw new Error(`Set ${INBOX_ORIGIN_ENV} to the origin of your inbox. The access key is sent nowhere else.`);
  }
}

/** The `inbox` block of kaas-qa.config.json. */
export interface InboxConfig {
  provider: 'mailpit' | 'http';
  url: string;
  /** HTTP only: a `KAAS_QA_INBOX_` env var that holds the access key, sent as a bearer token to `KAAS_QA_INBOX_ORIGIN`. */
  header_ref?: string;
}

/** The inbox from the config block, else a Mailpit inbox at `KAAS_QA_MAILPIT_URL`, else none. */
export function inboxFromConfig(
  cfg: InboxConfig | undefined,
  env: Record<string, string | undefined> = process.env,
  fetch?: FetchFn,
): InboxProvider | undefined {
  const url = cfg?.url || env[INBOX_ENV];
  if (!url) return undefined;
  if (!cfg?.url || cfg.provider === 'mailpit') return new MailpitInbox({ baseUrl: url, fetch });
  if (cfg.provider !== 'http') throw new Error('The inbox provider must be mailpit or http.');
  if (!cfg.header_ref) return new HttpInbox({ url, fetch });
  const refused = inboxKeyRefProblem(cfg.header_ref);
  if (refused) throw new Error(refused);
  allowKeyFor(url, env[INBOX_ORIGIN_ENV]);
  const key = env[cfg.header_ref];
  if (!key) throw new Error(`Set ${cfg.header_ref} to the access key of your inbox.`);
  return new HttpInbox({ url, headers: { authorization: `Bearer ${key}` }, fetch });
}
