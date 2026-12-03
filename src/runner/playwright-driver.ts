/// <reference lib="dom" />
/** Playwright driver: accessibility-style snapshots with element refs, and stable locators for specs. */
import type { Page } from '@playwright/test';
import { SECRET_AUTOCOMPLETE } from '../auth-data/index.ts';
import { attachPage, type PageLike as EvidencePage, type PageSink } from '../evidence/index.ts';
import { maskScreenshotOptions, type PageLike, type RedactRules } from '../redact/index.ts';
import { LocatorError, type Action, type Capture, type Driver, type Locator, type PageAction, type Snapshot } from './types.ts';

const REF_ATTR = 'data-kaas-ref';

/** Runs in the page. Tags visible, meaningful elements with refs and returns what a person would see. */
const collect = (attr: string) => {
  const roleOf = (el: Element): string | undefined => {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a' && el.hasAttribute('href')) return 'link';
    if (tag === 'button') return 'button';
    if (/^h[1-6]$/.test(tag)) return 'heading';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'li') return 'listitem';
    if (tag === 'p') return 'paragraph';
    if (tag === 'input') {
      const t = (el.getAttribute('type') ?? 'text').toLowerCase();
      if (t === 'checkbox' || t === 'radio') return t;
      if (t === 'submit' || t === 'button') return 'button';
      if (t === 'hidden') return undefined;
      return 'textbox';
    }
    return undefined;
  };
  const labelOf = (el: Element): string => {
    const aria = el.getAttribute('aria-label');
    if (aria) return aria.trim();
    const by = el.getAttribute('aria-labelledby');
    if (by) return by.split(/\s+/).map((id) => document.getElementById(id)?.textContent?.trim() ?? '').join(' ').trim();
    const id = el.getAttribute('id');
    const label = (id && document.querySelector(`label[for="${CSS.escape(id)}"]`)) || el.closest('label');
    if (label) return (label.textContent ?? '').replace(/\s+/g, ' ').trim();
    return '';
  };
  const nameOf = (el: Element, role: string): string => {
    const tag = el.tagName.toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'textarea') {
      const t = (el.getAttribute('type') ?? '').toLowerCase();
      if (t === 'submit' || t === 'button') return (el as HTMLInputElement).value;
      return labelOf(el) || el.getAttribute('placeholder') || '';
    }
    return labelOf(el) || (el.textContent ?? '').replace(/\s+/g, ' ').trim() || (role === 'img' ? (el.getAttribute('alt') ?? '') : '');
  };
  document.querySelectorAll(`[${attr}]`).forEach((n) => {
    for (const a of [attr, `${attr}-role`, `${attr}-name`]) n.removeAttribute(a);
  });
  const out: { ref: string; role: string; name: string; value?: string }[] = [];
  let n = 0;
  for (const el of Array.from(document.body.querySelectorAll('*'))) {
    const role = roleOf(el);
    if (!role) continue;
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none' || el.getClientRects().length === 0) continue;
    if (role === 'listitem' && el.querySelector('a,button,input,select,textarea')) continue;
    const ref = `e${++n}`;
    const entry: { ref: string; role: string; name: string; value?: string } = { ref, role, name: nameOf(el, role).slice(0, 200) };
    el.setAttribute(attr, ref);
    el.setAttribute(`${attr}-role`, role);
    el.setAttribute(`${attr}-name`, entry.name);
    if ((role === 'textbox' || role === 'combobox') && (el as HTMLInputElement).type !== 'password') {
      const v = (el as HTMLInputElement).value;
      if (v) entry.value = v;
    }
    out.push(entry);
  }
  return out;
};

const CONTENT_ROLES = new Set(['button', 'link', 'heading', 'checkbox', 'radio', 'option', 'tab', 'menuitem', 'cell']);

/** Runs in the page: a password input, or an input whose autocomplete says it takes a password or a one-time code. */
const takesSecret = (node: Node, autocomplete: readonly string[]): boolean => {
  const el = node as HTMLInputElement;
  if (el.tagName !== 'INPUT') return false;
  if (el.getAttribute('type')?.toLowerCase() === 'password') return true;
  const hints = (el.getAttribute('autocomplete') ?? '').toLowerCase().split(/\s+/);
  return hints.some((h) => autocomplete.includes(h));
};

export class PlaywrightDriver implements Driver {
  private readonly page: Page;
  private readonly close_: () => Promise<void>;

  constructor(page: Page, close: () => Promise<void>) {
    this.page = page;
    this.close_ = close;
  }

  async snapshot(): Promise<Snapshot> {
    const elements = await this.page.evaluate(collect, REF_ATTR);
    return { url: this.page.url(), title: await this.page.title(), elements };
  }

  private target(ref: string) {
    return this.page.locator(`[${REF_ATTR}="${ref}"]`);
  }

  private toPw(l: Locator) {
    switch (l.kind) {
      case 'label': return this.page.getByLabel(l.text, { exact: true });
      case 'role': return this.page.getByRole(l.role as Parameters<Page['getByRole']>[0], l.name === undefined ? {} : { name: l.name, exact: true });
      case 'testid': return this.page.getByTestId(l.id);
      case 'text': return this.page.getByText(l.text, { exact: true });
      case 'placeholder': return this.page.getByPlaceholder(l.text, { exact: true });
    }
  }

  /** The most stable locator that matches this element and only this element. */
  private async stable(ref: string): Promise<Locator> {
    const el = this.target(ref);
    if ((await el.count()) !== 1) throw new Error(`There is no element ${ref} on the page.`);
    const info = await el.evaluate((node, attr) => {
      const tag = node.tagName.toLowerCase();
      const id = node.getAttribute('id');
      const label = node.getAttribute('aria-label') || ((id && document.querySelector(`label[for="${CSS.escape(id)}"]`)) || node.closest('label'))?.textContent;
      return {
        tag,
        role: node.getAttribute('role'),
        type: node.getAttribute('type'),
        label: (label ?? '').replace(/\s+/g, ' ').trim(),
        text: (node.textContent ?? '').replace(/\s+/g, ' ').trim(),
        value: (node as HTMLInputElement).value ?? '',
        testid: node.getAttribute('data-testid'),
        placeholder: node.getAttribute('placeholder'),
        snapRole: node.getAttribute(`${attr}-role`) ?? '',
        snapName: node.getAttribute(`${attr}-name`) ?? '',
      };
    }, REF_ATTR);
    const candidates: Locator[] = [];
    const isField = ['input', 'select', 'textarea'].includes(info.tag) && info.type !== 'submit' && info.type !== 'button';
    if (isField && info.label) candidates.push({ kind: 'label', text: info.label });
    // Roles like status and paragraph take no name from their content, so a role locator would not match.
    const named = info.label !== '' || info.type === 'submit' || info.type === 'button' || CONTENT_ROLES.has(info.snapRole);
    if (info.snapName && named) candidates.push({ kind: 'role', role: info.snapRole, name: info.snapName });
    if (info.testid) candidates.push({ kind: 'testid', id: info.testid });
    if (info.placeholder) candidates.push({ kind: 'placeholder', text: info.placeholder });
    if (!isField && info.snapName) candidates.push({ kind: 'text', text: info.snapName });
    for (const c of candidates) if ((await this.toPw(c).count()) === 1) return c;
    throw new Error(`Element ${ref} has no unique accessible name, label or test id.`);
  }

  observe(sink: PageSink): void {
    attachPage(this.page as unknown as EvidencePage, sink);
  }

  async perform(a: Exclude<Action, { action: 'done' }>, secretOrigin?: string): Promise<PageAction> {
    try {
      if (a.action === 'goto' || a.action === 'expect_url') {
        await this.act(a);
        return a;
      }
      const locator = await this.stable(a.ref);
      const { ref: _ref, ...rest } = a;
      const recorded = { ...rest, locator } as PageAction;
      await this.act(recorded, secretOrigin);
      return recorded;
    } catch (e) {
      throw shortError(e, a.action);
    }
  }

  async replay(a: PageAction, secretOrigin?: string): Promise<void> {
    if ('locator' in a) {
      const el = this.toPw(a.locator);
      await el.first().waitFor({ state: 'attached', timeout: 5000 }).catch(() => undefined);
      const n = await el.count();
      if (n !== 1) throw new LocatorError(n === 0 ? 'The recorded locator matches nothing on the page.' : `The recorded locator matches ${n} elements.`);
    }
    try {
      await this.act(a, secretOrigin);
    } catch (e) {
      throw shortError(e, a.action);
    }
  }

  /**
   * The field to type into. For a secret it is a handle to the element, taken first and then checked: a handle dies
   * with its page, so a navigation after the check cannot move the value to another one. The page must be on the
   * app's origin, and the field must be one that takes a secret, never an ordinary box such as a comment.
   */
  private async field(l: Locator, timeout: number, secretOrigin?: string) {
    const found = this.toPw(l);
    if (secretOrigin === undefined) return found;
    const element = await found.elementHandle({ timeout });
    const frame = await element?.ownerFrame();
    if (!element || !frame || new URL(frame.url()).origin !== secretOrigin) throw new Error('A secret is only typed on a page of the app under test.');
    if (!(await element.evaluate(takesSecret, SECRET_AUTOCOMPLETE))) throw new Error('A secret is only typed into a password or one-time-code field.');
    return element;
  }

  private async act(a: PageAction, secretOrigin?: string): Promise<void> {
    const timeout = 5000;
    if (a.action === 'goto') {
      await this.page.goto(a.path);
      return;
    }
    if (a.action === 'expect_url') {
      await this.page.waitForURL((u) => u.href.includes(a.contains), { timeout });
      return;
    }
    const el = this.toPw(a.locator);
    switch (a.action) {
      case 'click': await el.click({ timeout }); return;
      case 'check': await el.check({ timeout }); return;
      case 'uncheck': await el.uncheck({ timeout }); return;
      case 'fill': await (await this.field(a.locator, timeout, secretOrigin)).fill(a.value, { timeout }); return;
      case 'select': await (await this.field(a.locator, timeout, secretOrigin)).selectOption(a.value, { timeout }); return;
      case 'press': await el.press(a.key, { timeout }); return;
      case 'expect_visible': await el.waitFor({ state: 'visible', timeout }); return;
      case 'expect_text': {
        const text = await el.innerText({ timeout });
        if (!text.includes(a.text)) throw new Error(`The element did not contain "${a.text}".`);
        return;
      }
    }
  }

  async capture(rules: RedactRules): Promise<Capture> {
    const masked = await this.page.evaluate((selectors) => {
      const out: string[] = [];
      for (const s of selectors) {
        try {
          document.querySelectorAll(s).forEach((el) => {
            const v = (el as HTMLInputElement).value;
            if (typeof v === 'string' && v) out.push(v);
            const t = (el.textContent ?? '').trim();
            if (t) out.push(t);
          });
        } catch {
          // An invalid selector masks nothing.
        }
      }
      return out;
    }, rules.selectors);
    const dom = await this.page.evaluate((selectors) => {
      const root = document.documentElement.cloneNode(true) as HTMLElement;
      for (const s of selectors) {
        try {
          root.querySelectorAll(s).forEach((el) => {
            el.removeAttribute('value');
            el.textContent = '[REDACTED]';
          });
        } catch {
          // An invalid selector masks nothing.
        }
      }
      return `<!doctype html>\n${root.outerHTML}`;
    }, rules.selectors);
    const m = await maskScreenshotOptions(this.page as unknown as PageLike, rules);
    let screenshot: Uint8Array;
    try {
      screenshot = await this.page.screenshot({ fullPage: true, ...(m.options as Parameters<Page['screenshot']>[0]) });
    } finally {
      await m.cleanup();
    }
    return { screenshot, dom, masked };
  }

  close(): Promise<void> {
    return this.close_();
  }
}

function shortError(e: unknown, action: string): Error {
  if (e instanceof LocatorError) return e;
  const msg = (e as Error).message.split('\n')[0] ?? 'The action failed.';
  return new Error(/Timeout|waiting for/i.test(msg) ? `The action timed out on ${action}.` : msg);
}

/** Launches Chromium against a base URL. Playwright is loaded here so the rest of the runner needs no browser. */
export async function launchDriver(baseUrl: string): Promise<PlaywrightDriver> {
  const { chromium } = await import('@playwright/test');
  // KAAS_QA_CHROMIUM points at a Chromium build to use instead of Playwright's own download.
  const executablePath = process.env.KAAS_QA_CHROMIUM;
  let browser;
  try {
    browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}) });
  } catch {
    throw new Error('The browser could not start. Run `npx playwright install chromium` and try again.');
  }
  const context = await browser.newContext({ baseURL: baseUrl });
  const page = await context.newPage();
  return new PlaywrightDriver(page, () => browser.close());
}
