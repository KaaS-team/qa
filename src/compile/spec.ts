/**
 * Turns a passing recording into a plain Playwright spec, with test data and email steps handled:
 * a value that came from a `{{data.set.key}}` or `(data: set.key)` reference reads from a `data` table at the top
 * of the spec, and "open the latest email to X and click the Y link" reads the inbox when the spec runs.
 */
import {
  INBOX_ENV, namedRefs, parseEmailLinkStep, resolveRecipient, SECRET_AUTOCOMPLETE, secretRefs, splitData, typesSecret,
  type TestDataConfig,
} from '../auth-data/index.ts';
import type { TestV1 } from '../contracts/index.ts';
import { defaultRules } from '../redact/index.ts';
import { actionCode, locatorCode } from '../runner/spec.ts';
import type { RecordedAction, Recording } from '../runner/types.ts';
import { resolveTestData } from './data.ts';

const q = (s: string) => JSON.stringify(s);
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

export { INBOX_ENV };

export interface EmailStep {
  /** A JS expression for the recipient: a string literal or a `data[...]` read. */
  to: string;
  /** The link word, for example `verify`. */
  link: string;
}

/** The email step as spec expressions. Adds any data its recipient reads to `data`. */
export function parseEmailStep(text: string, cfg: TestDataConfig | undefined, data: Record<string, string>, env?: string): EmailStep | undefined {
  const step = parseEmailLinkStep(text);
  if (!step) return undefined;
  const { address, key } = resolveRecipient(step.to, cfg, env, data);
  if (key === undefined) return { to: q(address), link: step.link };
  data[key] = address;
  return { to: `data[${q(key)}]`, link: step.link };
}

/** The inbox helper a spec with an email step carries. Mailpit's REST API, polled for up to 30 seconds. */
export const EMAIL_HELPER = [
  `/** The first link in the newest email to \`to\` that matches \`match\`, read from the Mailpit inbox at ${INBOX_ENV}. */`,
  'async function latestEmailLink(to: string, match: RegExp): Promise<string> {',
  `  const base = (process.env[${q(INBOX_ENV)}] ?? '').replace(/\\/+$/, '');`,
  `  if (!base) throw new Error('Set ${INBOX_ENV} to the address of your Mailpit inbox.');`,
  '  const deadline = Date.now() + 30_000;',
  '  for (;;) {',
  '    const list = await (await fetch(`${base}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}&limit=1`)).json();',
  '    const id: string | undefined = list.messages?.[0]?.ID;',
  '    if (id) {',
  '      const mail = await (await fetch(`${base}/api/v1/message/${encodeURIComponent(id)}`)).json();',
  '      const found = [',
  '        ...[...String(mail.HTML ?? \'\').matchAll(/href\\s*=\\s*["\']([^"\']+)["\']/gi)].map((x) => x[1] ?? \'\'),',
  '        ...[...String(mail.Text ?? \'\').matchAll(/https?:\\/\\/[^\\s<>"\')\\]]+/g)].map((x) => x[0]),',
  '      ].map((l) => l.replace(/&amp;/g, \'&\').replace(/[.,;]+$/, \'\'));',
  '      const link = found.find((l) => /^https?:\\/\\//i.test(l) && match.test(l));',
  '      if (link) return link;',
  '      throw new Error(`The newest email to ${to} has no matching link.`);',
  '    }',
  '    if (Date.now() > deadline) throw new Error(`No email for ${to} arrived in time.`);',
  '    await new Promise((r) => setTimeout(r, 1000));',
  '  }',
  '}',
].join('\n');

/** Escapes a string for use inside a RegExp, written into the spec. */
const ESCAPE_IN_SPEC = '.replace(/[.*+?^${}()|[\\]\\\\]/g, \'\\\\$&\')';

/** The helper a spec that types a secret carries: the same limits the runner holds a secret to. */
export const SECRET_FIELD_HELPER = [
  '/** A secret is only typed into a password or one-time-code field on a page of the app under test. */',
  'async function appField(field: Locator, baseURL: string | undefined) {',
  "  if (!baseURL) throw new Error('Set baseURL in the Playwright config, so a secret is only typed into your app.');",
  '  const element = await field.elementHandle();',
  '  const frame = await element?.ownerFrame();',
  '  if (!element || !frame || new URL(frame.url()).origin !== new URL(baseURL).origin) {',
  "    throw new Error('A secret is only typed on a page of the app under test.');",
  '  }',
  '  const takes = await element.evaluate((node, hints) => {',
  '    const el = node as HTMLInputElement;',
  "    if (el.tagName !== 'INPUT') return false;",
  "    if (el.getAttribute('type')?.toLowerCase() === 'password') return true;",
  "    return (el.getAttribute('autocomplete') ?? '').toLowerCase().split(/\\s+/).some((h) => hints.includes(h));",
  `  }, ${JSON.stringify(SECRET_AUTOCOMPLETE)});`,
  "  if (!takes) throw new Error('A secret is only typed into a password or one-time-code field.');",
  '  return element;',
  '}',
].join('\n');

/** The data keys a fill or select reads, by reference or by a literal that equals a data value. */
function valueRefs(value: string, data: Record<string, string>): string[] {
  const refs = splitData(value).flatMap((p) => (typeof p === 'string' ? [] : [p.ref]));
  if (refs.length > 0) return refs;
  const key = value === '' ? undefined : Object.keys(data).find((k) => data[k] === value);
  return key === undefined ? [] : [key];
}

const fillsSecret = (a: RecordedAction, data: Record<string, string>, secrets: ReadonlySet<string>): boolean =>
  (a.action === 'fill' || a.action === 'select') && valueRefs(a.value, data).some((r) => secrets.has(r));

/**
 * One spec line, with a value that came from test data read from the `data` table instead of written inline. The
 * recording holds a data reference where the model wrote one; a literal that equals a data value reads it too.
 * A fill or select of one of `secrets` goes through `appField`.
 */
export function dataActionCode(a: RecordedAction, data: Record<string, string>, secrets: ReadonlySet<string> = new Set()): string {
  const referenced = (v: string) => splitData(v).some((p) => typeof p !== 'string');
  const joined = (v: string) => splitData(v).map((p) => (typeof p === 'string' ? q(p) : `data[${q(p.ref)}]`)).join(' + ');
  const read = (v: string) => {
    if (referenced(v)) return joined(v);
    const key = v === '' ? undefined : Object.keys(data).find((k) => data[k] === v);
    return key === undefined ? q(v) : `data[${q(key)}]`;
  };
  const secret = fillsSecret(a, data, secrets);
  const type = (locator: string, method: string, expr: string) =>
    secret ? `await (await appField(${locator}, baseURL)).${method}(${expr});` : `await ${locator}.${method}(${expr});`;
  switch (a.action) {
    case 'fill': return type(locatorCode(a.locator), 'fill', read(a.value));
    case 'select': return type(locatorCode(a.locator), 'selectOption', read(a.value));
    case 'expect_text': return `await expect(${locatorCode(a.locator)}).toContainText(${read(a.text)});`;
    case 'goto': return referenced(a.path) ? `await page.goto(${joined(a.path)});` : actionCode(a);
    case 'expect_url':
      return referenced(a.contains) ? `await expect(page).toHaveURL(new RegExp((${joined(a.contains)})${ESCAPE_IN_SPEC}));` : actionCode(a);
    default: return actionCode(a);
  }
}

export interface CompileOptions {
  data?: TestDataConfig;
  /** Environment whose data overrides apply, for example `staging`. */
  env?: string;
  /** Data keys whose values are secrets. Defaults to the keys the redaction rules name. */
  secretKeys?: string[];
}

export function compileTestSpec(test: TestV1, rec: Recording, o: CompileOptions = {}): string {
  const data = resolveTestData(test, o.data, o.env);
  const body: string[] = [];
  let usesEmail = false;
  let usesSecret = false;
  for (const s of rec.steps) {
    body.push(`  // ${s.kind === 'step' ? 'Step' : 'Expect'}: ${oneLine(s.text)}`);
    const email = s.kind === 'step' ? parseEmailStep(s.text, o.data, data, o.env) : undefined;
    if (email) {
      usesEmail = true;
      body.push(`  await page.goto(await latestEmailLink(${email.to}, /${escapeRe(email.link)}/i));`);
      continue;
    }
    const secrets = secretRefs(Object.keys(data), o.secretKeys ?? defaultRules.keys);
    for (const a of s.actions) {
      if (a.action !== 'email_link') typesSecret(a, namedRefs(s), secrets);
      usesSecret ||= fillsSecret(a, data, secrets);
      body.push(`  ${dataActionCode(a, data, secrets)}`);
    }
  }
  const keys = Object.keys(data).sort();
  const table = keys.length === 0 ? [] : ['const data: Record<string, string> = {', ...keys.map((k) => `  ${q(k)}: ${q(data[k] as string)},`), '};', ''];
  return [
    `// Generated by kaas-qa from ${rec.source}`,
    '// Source of truth: that markdown file. Recompile after editing it, or own this spec from here.',
    `import { test, expect${usesSecret ? ', type Locator' : ''} } from '@playwright/test';`,
    '',
    ...table,
    ...(usesEmail ? [EMAIL_HELPER, ''] : []),
    ...(usesSecret ? [SECRET_FIELD_HELPER, ''] : []),
    `test(${q(rec.title)}, async ({ page${usesSecret ? ', baseURL' : ''} }) => {`,
    ...body,
    '});',
    '',
  ].join('\n');
}
