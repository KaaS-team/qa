// Plain-English step: "open the latest email to X and click the confirm link".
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

const STEP = /^open the latest email to (\S+) and click the (\w[\w -]*?) link$/i;

/** Parse the sentence form of the step. Returns undefined when the text is some other step. */
export function parseEmailLinkStep(text: string): EmailLinkStep | undefined {
  const m = STEP.exec(text.trim());
  if (!m) return undefined;
  const word = (m[2] ?? '').trim().toLowerCase();
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return { to: m[1] ?? '', linkMatch: new RegExp(escaped, 'i') };
}
