/**
 * The one helper page scripts use to draw what they fetch. Text always goes in as text nodes, never as HTML, so a
 * name or URL from the API cannot inject markup, and no `style` attribute is ever set (the CSP blocks them).
 */
type Child = Node | string | null | undefined | false;

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | boolean | undefined> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k === 'style' || k.startsWith('on')) throw new Error(`el(): ${k} is not allowed under the CSP`);
    node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) node.append(c);
  return node;
}

/** Shows the element marked `data-state="<state>"` inside `root` and hides its siblings. */
export function showState(root: Element, state: string): void {
  for (const node of root.querySelectorAll<HTMLElement>(':scope > [data-state]')) node.hidden = node.dataset.state !== state;
}
