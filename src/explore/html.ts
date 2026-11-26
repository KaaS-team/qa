/** Small HTML reader for the crawl: title, links, forms and primary buttons. No browser needed. */
export interface FormInfo {
  action: string;
  method: string;
  fields: string[];
  hasPassword: boolean;
  submit: string;
}

export interface PageInfo {
  title: string;
  links: Array<{ href: string; text: string }>;
  forms: FormInfo[];
  buttons: string[];
}

const clean = (s: string): string =>
  s
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();

function attr(tag: string, name: string): string {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : '';
}

export function parseHtml(html: string): PageInfo {
  const body = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '');
  const title = clean(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(body)?.[1] ?? '');
  const links: PageInfo['links'] = [];
  for (const m of body.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = attr(m[1] ?? '', 'href');
    if (href) links.push({ href, text: clean(m[2] ?? '') });
  }
  const forms: FormInfo[] = [];
  const formBodies: string[] = [];
  for (const m of body.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    const inner = m[2] ?? '';
    formBodies.push(inner);
    const fields: string[] = [];
    let hasPassword = false;
    for (const f of inner.matchAll(/<(input|select|textarea)\b([^>]*)>/gi)) {
      const type = attr(f[2] ?? '', 'type').toLowerCase();
      if (type === 'submit' || type === 'hidden') continue;
      if (type === 'password') hasPassword = true;
      const name = attr(f[2] ?? '', 'name');
      if (name) fields.push(name);
    }
    const btn = /<button\b[^>]*>([\s\S]*?)<\/button>/i.exec(inner);
    const submitInput = /<input\b[^>]*type\s*=\s*["']?submit["']?[^>]*>/i.exec(inner);
    forms.push({
      action: attr(m[1] ?? '', 'action'),
      method: (attr(m[1] ?? '', 'method') || 'get').toLowerCase(),
      fields,
      hasPassword,
      submit: clean(btn?.[1] ?? '') || attr(submitInput?.[0] ?? '', 'value') || 'Submit',
    });
  }
  let outside = body;
  for (const f of formBodies) outside = outside.replace(f, '');
  const buttons = [...outside.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/gi)].map((m) => clean(m[1] ?? '')).filter(Boolean);
  return { title, links, forms, buttons };
}
