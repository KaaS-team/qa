/**
 * A small element builder for the runs pages. Text always goes in as text nodes and links pass safeHref, so API
 * data never becomes markup. No inline style or handler attributes: the page CSP forbids both.
 */
import { safeHref, type Tone } from './model.ts';

type Child = Node | string | number | null | undefined | false;
type Attrs = Record<string, string | number | boolean | null | undefined>;

export function h(tag: string, attrs: Attrs = {}, ...children: (Child | Child[])[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (/^on/i.test(k) || k === 'style') continue;
    if (k === 'href' || k === 'src' || k === 'poster') {
      const safe = safeHref(String(v));
      if (safe) el.setAttribute(k, safe);
      continue;
    }
    el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
  return el;
}

export const chip = (t: Tone, text: string): HTMLElement => h('span', { class: `rn-chip rn-${t}` }, text);

/** Replaces a region's content and tells assistive tech it is no longer loading. */
export function fill(region: Element, ...nodes: Node[]): void {
  region.replaceChildren(...nodes);
  region.removeAttribute('aria-busy');
}

export function problem(title: string, body: string): HTMLElement {
  return h('div', { class: 'rn-empty', role: 'status' }, h('h2', {}, title), body ? h('p', {}, body) : null);
}
