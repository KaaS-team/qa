/**
 * A small namespace-aware XML reader and Exclusive XML Canonicalization (xml-exc-c14n) for SAML.
 * It reads what SAML responses use and refuses the rest: DOCTYPE, entity declarations and processing
 * instructions other than the XML declaration are errors, comments are dropped, CDATA becomes text.
 */
export interface XAttr { name: string; prefix: string; local: string; ns: string; value: string }
export interface XNode {
  name: string;
  prefix: string;
  local: string;
  ns: string;
  attrs: XAttr[];
  /** Namespace declarations written on this element: prefix ('' for the default) to URI. */
  decls: Map<string, string>;
  children: (XNode | string)[];
  parent?: XNode;
}

const ENT: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
function unescapeXml(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (_, e: string) => {
    if (e.startsWith('#x')) return String.fromCodePoint(parseInt(e.slice(2), 16));
    if (e.startsWith('#')) return String.fromCodePoint(parseInt(e.slice(1), 10));
    const v = ENT[e];
    if (v === undefined) throw new Error(`unknown entity &${e};`);
    return v;
  });
}

/** Resolves a prefix at a node through its ancestors. '' is the default namespace. */
export function lookupNs(n: XNode | undefined, prefix: string): string | undefined {
  for (let c = n; c; c = c.parent) {
    const v = c.decls.get(prefix);
    if (v !== undefined) return v;
  }
  return prefix === 'xml' ? 'http://www.w3.org/XML/1998/namespace' : undefined;
}

export function parseXml(input: string): XNode {
  const src = input.replace(/\r\n?/g, '\n');
  if (/<!DOCTYPE/i.test(src) || /<!ENTITY/i.test(src)) throw new Error('DOCTYPE and entity declarations are not accepted');
  let i = 0;
  let root: XNode | undefined;
  let cur: XNode | undefined;
  const text = (t: string) => {
    if (!t) return;
    if (!cur) {
      if (t.trim()) throw new Error('text outside the root element');
      return;
    }
    const last = cur.children[cur.children.length - 1];
    if (typeof last === 'string') cur.children[cur.children.length - 1] = last + t;
    else cur.children.push(t);
  };
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt < 0) {
      text(unescapeXml(src.slice(i)));
      break;
    }
    if (lt > i) text(unescapeXml(src.slice(i, lt)));
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      if (end < 0) throw new Error('unterminated comment');
      i = end + 3;
    } else if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt);
      if (end < 0) throw new Error('unterminated CDATA');
      text(src.slice(lt + 9, end));
      i = end + 3;
    } else if (src.startsWith('<?', lt)) {
      const end = src.indexOf('?>', lt);
      if (end < 0) throw new Error('unterminated processing instruction');
      if (!/^<\?xml[\s?]/.test(src.slice(lt, end + 2)) || lt !== 0) throw new Error('processing instructions are not accepted');
      i = end + 2;
    } else if (src.startsWith('</', lt)) {
      const end = src.indexOf('>', lt);
      const name = src.slice(lt + 2, end).trim();
      if (end < 0 || !cur || cur.name !== name) throw new Error('mismatched end tag');
      cur = cur.parent;
      i = end + 1;
    } else {
      const m = /^<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/.exec(src.slice(lt));
      if (!m) throw new Error('malformed start tag');
      const name = m[1] as string;
      const colon = name.indexOf(':');
      const node: XNode = { name, prefix: colon < 0 ? '' : name.slice(0, colon), local: colon < 0 ? name : name.slice(colon + 1), ns: '', attrs: [], decls: new Map(), children: [], parent: cur };
      const raw: { name: string; value: string }[] = [];
      for (const a of (m[2] as string).matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        const value = unescapeXml((a[2] ?? a[3] ?? '').replace(/[\t\n]/g, ' '));
        if (raw.some((r) => r.name === a[1])) throw new Error('duplicate attribute');
        raw.push({ name: a[1] as string, value });
      }
      for (const a of raw) {
        if (a.name === 'xmlns') node.decls.set('', a.value);
        else if (a.name.startsWith('xmlns:')) node.decls.set(a.name.slice(6), a.value);
      }
      const ns = lookupNs(node, node.prefix);
      if (node.prefix && ns === undefined) throw new Error(`unbound prefix ${node.prefix}`);
      node.ns = ns ?? '';
      for (const a of raw) {
        if (a.name === 'xmlns' || a.name.startsWith('xmlns:')) continue;
        const c = a.name.indexOf(':');
        const prefix = c < 0 ? '' : a.name.slice(0, c);
        const auri = prefix ? lookupNs(node, prefix) : '';
        if (prefix && auri === undefined) throw new Error(`unbound prefix ${prefix}`);
        node.attrs.push({ name: a.name, prefix, local: c < 0 ? a.name : a.name.slice(c + 1), ns: auri ?? '', value: a.value });
      }
      if (cur) cur.children.push(node);
      else if (root) throw new Error('more than one root element');
      else root = node;
      i = lt + m[0].length;
      if (!m[3]) cur = node;
    }
  }
  if (!root || cur) throw new Error('the document is not well formed');
  return root;
}

export const elementChildren = (n: XNode): XNode[] => n.children.filter((c): c is XNode => typeof c !== 'string');
export const textOf = (n: XNode): string => n.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('');
export const attr = (n: XNode, local: string): string | undefined => n.attrs.find((a) => a.local === local && a.ns === '')?.value;

const escText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#xD;');
const escAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;').replace(/\t/g, '&#x9;').replace(/\n/g, '&#xA;').replace(/\r/g, '&#xD;');

/**
 * Exclusive canonical form of `node`, leaving out `omit` (the enveloped Signature). A namespace
 * declaration is written on the first element that visibly uses its prefix. `inclusive` names
 * prefixes that are always treated as used (InclusiveNamespaces PrefixList).
 */
export function canonicalize(node: XNode, omit?: XNode, inclusive: string[] = []): string {
  const walk = (n: XNode, rendered: Map<string, string>): string => {
    const used = new Set<string>([n.prefix, ...n.attrs.filter((a) => a.prefix).map((a) => a.prefix), ...inclusive]);
    const out = new Map(rendered);
    const decls: [string, string][] = [];
    for (const p of [...used].sort()) {
      const uri = lookupNs(n, p);
      if (p === 'xml') continue;
      if (uri === undefined) {
        if (p === '' && (rendered.get('') ?? '') !== '') {
          decls.push(['', '']);
          out.set('', '');
        }
        continue;
      }
      if (p === '' && uri === '' && !rendered.has('')) continue;
      if (rendered.get(p) !== uri) {
        decls.push([p, uri]);
        out.set(p, uri);
      }
    }
    decls.sort((a, b) => a[0].localeCompare(b[0]));
    const attrs = [...n.attrs].sort((a, b) => (a.ns === b.ns ? (a.local < b.local ? -1 : a.local > b.local ? 1 : 0) : a.ns < b.ns ? -1 : 1));
    let s = `<${n.name}`;
    for (const [p, uri] of decls) s += p ? ` xmlns:${p}="${escAttr(uri)}"` : ` xmlns="${escAttr(uri)}"`;
    for (const a of attrs) s += ` ${a.name}="${escAttr(a.value)}"`;
    s += '>';
    for (const c of n.children) {
      if (typeof c === 'string') s += escText(c);
      else if (c !== omit) s += walk(c, out);
    }
    return `${s}</${n.name}>`;
  };
  return walk(node, new Map());
}
