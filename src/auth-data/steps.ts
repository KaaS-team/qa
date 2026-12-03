// Plain-English step: "open the latest email to X and click the confirm link".
import { applyData, resolveDataSet, splitData, type TestDataConfig } from './data.ts';
import { pickLink, waitForEmail, type InboxProvider, type WaitOptions } from './inbox.ts';

export interface EmailLinkStep {
  to: string;
  /** Which link to click. Defaults to a link that looks like confirm, verify, magic or reset. */
  linkMatch?: RegExp;
  wait?: WaitOptions;
}

/** Find the email, pick the link and hand it to `open` (for a browser, `page.goto`). Returns the link. */
export async function openLatestEmailLink(
  inbox: InboxProvider,
  step: EmailLinkStep,
  open: (url: string) => Promise<unknown>,
): Promise<string> {
  const mail = await waitForEmail(inbox, step.to, step.wait);
  const link = pickLink(mail, step.linkMatch);
  await open(link);
  return link;
}

const STEP = /^open the latest email to (.+?) and click the (\w[\w -]*?) link$/i;

export interface ParsedEmailStep extends EmailLinkStep {
  /** The link word in lower case, for example `verify`. */
  link: string;
  linkMatch: RegExp;
}

export function linkPattern(word: string): RegExp {
  return new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
}

/** Parse the sentence form of the step. `to` is the recipient as written. Returns undefined when the text is some other step. */
export function parseEmailLinkStep(text: string): ParsedEmailStep | undefined {
  const m = STEP.exec(text.replace(/\s+/g, ' ').trim());
  if (!m) return undefined;
  const link = (m[2] as string).trim().toLowerCase();
  return { to: (m[1] as string).trim(), link, linkMatch: linkPattern(link) };
}

/**
 * The address a recipient names: an address, one data reference, or a persona whose data set has an `email` key
 * ("the owner" reads `owner.email`). `known` holds values already resolved. `key` is set when data was read.
 */
export function resolveRecipient(
  who: string,
  cfg: TestDataConfig | undefined,
  env?: string,
  known: Record<string, string> = {},
): { address: string; key?: string } {
  const parts = splitData(who);
  const only = parts.length === 1 ? parts[0] : undefined;
  if (only !== undefined && typeof only !== 'string') {
    const address = known[only.ref] ?? (cfg ? applyData(who, cfg, env) : undefined);
    if (address === undefined) throw new Error(`The email step to ${who} uses ${only.ref}, but there is no data.json.`);
    return { address, key: only.ref };
  }
  if (who.includes('@')) return { address: who };
  const persona = who.replace(/^the\s+/i, '');
  const set = cfg?.sets[persona];
  if (cfg && set && typeof set['email'] === 'string') {
    return { address: resolveDataSet(cfg, persona, env)['email'] as string, key: [persona, 'email'].join('.') };
  }
  throw new Error(`The email step names "${who}", which is not an address and has no ${persona}.email in data.json.`);
}
