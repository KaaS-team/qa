/**
 * Turns a passing recording into a plain Playwright spec, with test data and email steps handled:
 * a value that came from a `{{data.set.key}}` or `(data: set.key)` reference reads from a `data` table at the top
 * of the spec, and "open the latest email to X and click the Y link" reads the inbox when the spec runs.
 */
import { INBOX_ENV, parseEmailLinkStep, resolveRecipient, splitData, type TestDataConfig } from '../auth-data/index.ts';
import type { TestV1 } from '../contracts/index.ts';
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

/**
 * One spec line, with a value that came from test data read from the `data` table instead of written inline. The
 * recording holds a data reference where the model wrote one; a literal that equals a data value reads it too.
 */
export function dataActionCode(a: RecordedAction, data: Record<string, string>): string {
  const referenced = (v: string) => splitData(v).some((p) => typeof p !== 'string');
  const joined = (v: string) => splitData(v).map((p) => (typeof p === 'string' ? q(p) : `data[${q(p.ref)}]`)).join(' + ');
  const read = (v: string) => {
    if (referenced(v)) return joined(v);
    const key = v === '' ? undefined : Object.keys(data).find((k) => data[k] === v);
    return key === undefined ? q(v) : `data[${q(key)}]`;
  };
  switch (a.action) {
    case 'fill': return `await ${locatorCode(a.locator)}.fill(${read(a.value)});`;
    case 'select': return `await ${locatorCode(a.locator)}.selectOption(${read(a.value)});`;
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
}

export function compileTestSpec(test: TestV1, rec: Recording, o: CompileOptions = {}): string {
  const data = resolveTestData(test, o.data, o.env);
  const body: string[] = [];
  let usesEmail = false;
  for (const s of rec.steps) {
    body.push(`  // ${s.kind === 'step' ? 'Step' : 'Expect'}: ${oneLine(s.text)}`);
    const email = s.kind === 'step' ? parseEmailStep(s.text, o.data, data, o.env) : undefined;
    if (email) {
      usesEmail = true;
      body.push(`  await page.goto(await latestEmailLink(${email.to}, /${escapeRe(email.link)}/i));`);
      continue;
    }
    body.push(...s.actions.map((a) => `  ${dataActionCode(a, data)}`));
  }
  const keys = Object.keys(data).sort();
  const table = keys.length === 0 ? [] : ['const data: Record<string, string> = {', ...keys.map((k) => `  ${q(k)}: ${q(data[k] as string)},`), '};', ''];
  return [
    `// Generated by kaas-qa from ${rec.source}`,
    '// Source of truth: that markdown file. Recompile after editing it, or own this spec from here.',
    "import { test, expect } from '@playwright/test';",
    '',
    ...table,
    ...(usesEmail ? [EMAIL_HELPER, ''] : []),
    `test(${q(rec.title)}, async ({ page }) => {`,
    ...body,
    '});',
    '',
  ].join('\n');
}
