/** Screenshot masking: DOM boxes for selectors and for detected emails and card numbers. */
import { defaultRules } from './rules.ts';
import type { RedactRules } from './rules.ts';

/* The code below runs in the browser. This repo compiles without the DOM lib, so declare what it uses. */
/* eslint-disable @typescript-eslint/no-explicit-any */
declare const document: any;
declare const window: any;
declare const NodeFilter: any;
type DOMRect = { x: number; y: number; width: number; height: number };

export interface MaskBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The slice of a Playwright Page that masking uses. */
export interface PageLike {
  evaluate<R, A>(fn: (arg: A) => R, arg: A): Promise<R>;
  locator(selector: string): unknown;
}

interface Scan {
  email: boolean;
  card: boolean;
  patterns: { regex: string; flags: string }[];
  selectors: string[];
}

/** Runs in the page. Returns viewport boxes for selector matches and for text nodes with PII. */
function scanDom(scan: Scan): MaskBox[] {
  const boxes: MaskBox[] = [];
  const add = (r: DOMRect) => {
    if (r.width > 0 && r.height > 0) boxes.push({ x: r.x + window.scrollX, y: r.y + window.scrollY, width: r.width, height: r.height });
  };
  for (const sel of scan.selectors) {
    try {
      document.querySelectorAll(sel).forEach((el: any) => add(el.getBoundingClientRect()));
    } catch {
      /* skip an invalid selector */
    }
  }
  const res: RegExp[] = [];
  if (scan.email) res.push(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g);
  if (scan.card) res.push(/(?<![\dA-Za-z])\d(?:[ -]?\d){12,18}(?![\dA-Za-z])/g);
  for (const p of scan.patterns) res.push(new RegExp(p.regex, p.flags.includes('g') ? p.flags : p.flags + 'g'));
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n.nodeValue ?? '';
    for (const re of res) {
      for (const m of text.matchAll(re)) {
        const range = document.createRange();
        range.setStart(n, m.index ?? 0);
        range.setEnd(n, (m.index ?? 0) + m[0].length);
        const isCardShape = /^\d[\d -]+\d$/.test(m[0]);
        if (isCardShape) {
          const d = m[0].replace(/\D/g, '');
          let sum = 0;
          let alt = false;
          for (let i = d.length - 1; i >= 0; i--) {
            let x = d.charCodeAt(i) - 48;
            if (alt) {
              x *= 2;
              if (x > 9) x -= 9;
            }
            sum += x;
            alt = !alt;
          }
          if (d.length < 13 || d.length > 19 || sum % 10 !== 0) continue;
        }
        for (const r of Array.from(range.getClientRects()) as DOMRect[]) add(r);
      }
    }
  }
  return boxes;
}

export async function findPiiBoxes(page: PageLike, rules: RedactRules = defaultRules): Promise<MaskBox[]> {
  return page.evaluate(scanDom, {
    email: rules.email,
    card: rules.card,
    patterns: rules.patterns.map((p) => ({ regex: p.regex, flags: p.flags ?? '' })),
    selectors: rules.selectors,
  });
}

/**
 * Options for `page.screenshot()`. Selector boxes use Playwright's own `mask`. Detected text gets
 * overlay boxes injected for the shot. Call `cleanup()` after the screenshot.
 */
export async function maskScreenshotOptions(
  page: PageLike,
  rules: RedactRules = defaultRules,
): Promise<{ options: { mask: unknown[]; maskColor: string }; boxes: MaskBox[]; cleanup(): Promise<void> }> {
  const boxes = await findPiiBoxes(page, rules);
  await page.evaluate((bs: MaskBox[]) => {
    const host = document.createElement('div');
    host.id = '__kaas_redact__';
    host.style.cssText = 'position:absolute;left:0;top:0;pointer-events:none;z-index:2147483647';
    for (const b of bs) {
      const d = document.createElement('div');
      d.style.cssText = `position:absolute;background:#000;left:${b.x}px;top:${b.y}px;width:${b.width}px;height:${b.height}px`;
      host.appendChild(d);
    }
    document.body.appendChild(host);
  }, boxes);
  return {
    options: { mask: rules.selectors.map((s) => page.locator(s)), maskColor: '#000000' },
    boxes,
    async cleanup() {
      await page.evaluate(() => document.getElementById('__kaas_redact__')?.remove(), undefined);
    },
  };
}

