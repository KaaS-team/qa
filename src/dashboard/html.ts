/**
 * Safe HTML and the KaaS ui partials, written in TypeScript.
 * The markup matches the Go partials in github.com/KaaS-team/ui templates/, so the vendored CSS styles it.
 * Every value is escaped unless it is already Html, so page code never builds markup from raw strings.
 */

export class Html {
  readonly value: string;
  constructor(value: string) {
    this.value = value;
  }
  toString(): string {
    return this.value;
  }
}

export type Child = Html | string | number | null | undefined | false | Child[];

export function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function render(c: Child): string {
  if (c === null || c === undefined || c === false) return '';
  if (Array.isArray(c)) return c.map(render).join('');
  if (c instanceof Html) return c.value;
  return esc(String(c));
}

/** Tagged template: interpolations are escaped, Html values pass through. */
export function html(strings: TemplateStringsArray, ...values: Child[]): Html {
  let out = strings[0] ?? '';
  values.forEach((v, i) => {
    out += render(v) + (strings[i + 1] ?? '');
  });
  return new Html(out);
}

export const raw = (s: string): Html => new Html(s);
export const join = (items: Child[]): Html => new Html(render(items));

export type Status = 'pass' | 'wait' | 'fail' | 'info' | '';

const statusAttr = (s: Status | undefined) => (s ? html` data-status="${s}"` : '');

/** chip: a short status label. */
export const chip = (label: string, status?: Status): Html => html`<span class="ui-chip"${statusAttr(status)}>${label}</span>`;

/** stat: one number with its label and an optional change. */
export function stat(label: string, value: string, delta?: string, status?: Status): Html {
  return html`<div class="ui-stat"${statusAttr(status)}>
<p class="ui-stat-label">${label}</p>
<p class="ui-stat-value">${value || '–'}</p>
${delta ? html`<p class="ui-stat-delta">${delta}</p>` : ''}
</div>`;
}

export interface Button {
  label: string;
  href?: string;
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm';
  /** A button inside a form submits it. */
  type?: 'button' | 'submit';
}

export function button(b: Button): Html {
  const v = b.variant ? html` data-variant="${b.variant}"` : '';
  const s = b.size ? html` data-size="${b.size}"` : '';
  if (b.href) return html`<a class="ui-button" href="${b.href}"${v}${s}>${b.label}</a>`;
  return html`<button class="ui-button" type="${b.type ?? 'button'}"${v}${s}>${b.label}</button>`;
}

/** empty: what a list says when it has nothing yet. */
export function empty(title: string, body?: string, action?: Button): Html {
  return html`<div class="ui-empty">
<p class="ui-empty-title">${title}</p>
${body ? html`<p>${body}</p>` : ''}
${action ? button(action) : ''}
</div>`;
}

/** attention: an item that needs a person. */
export function attention(title: string, body: string, status: Status, action?: Button): Html {
  const role = status === 'fail' ? 'alert' : 'status';
  return html`<div class="ui-attention" role="${role}"${statusAttr(status)}>
<p class="ui-attention-title">${title}</p>
<p class="ui-attention-body">${body}</p>
${action ? button(action) : ''}
</div>`;
}

export interface Cell {
  content: Child;
  num?: boolean;
  wrap?: boolean;
  actions?: boolean;
  wide?: boolean;
}
export interface Row {
  cells: (Cell | Child)[];
  status?: Status;
}
export interface Column {
  label: string;
  num?: boolean;
  actions?: boolean;
  /** Hidden at phone width, so the columns that matter fit without scrolling. */
  wide?: boolean;
}

const isCell = (c: Cell | Child): c is Cell => typeof c === 'object' && c !== null && !Array.isArray(c) && !(c instanceof Html) && 'content' in c;

/** table: a data table, or its empty state when there are no rows. */
export function table(caption: string, columns: Column[], rows: Row[], whenEmpty: Html, height?: 'md'): Html {
  if (rows.length === 0) return whenEmpty;
  const cls = (c: { num?: boolean; wrap?: boolean; actions?: boolean; wide?: boolean }) => {
    const names = [c.num ? 'ui-num' : '', c.wrap ? 'ui-wrap' : '', c.actions ? 'ui-actions' : '', c.wide ? 'dash-wide' : ''].filter(Boolean).join(' ');
    return names ? html` class="${names}"` : '';
  };
  const head = columns.map((c) => html`<th scope="col"${cls(c)}>${c.actions ? html`<span class="ui-visually-hidden">${c.label}</span>` : c.label}</th>`);
  const body = rows.map((r) => {
    const cells = r.cells.map((c, i) => {
      const col = columns[i];
      const cell: Cell = isCell(c) ? { ...c, wide: col?.wide } : { content: c, num: col?.num, actions: col?.actions, wide: col?.wide };
      return html`<td${cls(cell)}>${cell.content}</td>`;
    });
    return html`<tr${statusAttr(r.status)}>${cells}</tr>\n`;
  });
  return html`<div class="ui-table-wrap" role="region" aria-label="${caption}, scrollable" tabindex="0"${height ? html` data-height="${height}"` : ''}>
<table class="ui-table">
<caption>${caption}</caption>
<thead><tr>${head}</tr></thead>
<tbody>
${body}</tbody>
</table>
</div>`;
}

export interface LogLine {
  text: string;
  time?: string;
  status?: Status;
}

/** log: output lines in an ARIA log region. */
export function log(title: string, lines: LogLine[], whenEmpty: string): Html {
  const body = lines.length
    ? lines.map((l) => html`<span class="ui-log-line"${statusAttr(l.status)}>${l.time ? html`<time>${l.time}</time> ` : ''}${l.text}</span>\n`)
    : html`<span class="ui-log-line">${whenEmpty}</span>`;
  return html`<section class="ui-log-wrap">
<h3>${title}</h3>
<pre class="ui-log" role="log" tabindex="0" aria-label="${title} output">${body}</pre>
</section>`;
}

export interface TimelineEvent {
  time: string;
  title: Child;
  body?: Child;
  duration?: string;
  status?: Status;
  current?: boolean;
}

/** timeline: events oldest first. */
export function timeline(label: string, events: TimelineEvent[], whenEmpty: string): Html {
  if (events.length === 0) return html`<p class="ui-timeline-empty">${whenEmpty}</p>`;
  const items = events.map(
    (e) => html`<li${statusAttr(e.status)}${e.current ? html` aria-current="step"` : ''}>
<time>${e.time}</time>
<p class="ui-timeline-title">${e.title}</p>
${e.duration ? html`<span class="ui-timeline-duration">${e.duration}</span>` : ''}
${e.body ? html`<p>${e.body}</p>` : ''}
</li>\n`,
  );
  return html`<ol class="ui-timeline" aria-label="${label}">
${items}</ol>`;
}

export interface NavItem {
  label: string;
  href: string;
  count?: number;
}
export interface NavGroup {
  heading?: string;
  items: NavItem[];
}

/** pageHeader: the page title, one line of context and the page actions. */
export function pageHeader(title: string, sub: Child, actions?: Html): Html {
  return html`<header class="ui-page-header">
<div>
<h1>${title}</h1>
${sub ? html`<p>${sub}</p>` : ''}
</div>
${actions ? html`<div class="ui-row">${actions}</div>` : ''}
</header>`;
}

export interface Crumb {
  label: string;
  href?: string;
}

export interface ShellOptions {
  title: string;
  current: string;
  nav: NavGroup[];
  crumbs: Crumb[];
  body: Html;
  brand: string;
  /** Extra stylesheet names served under /_ui/. */
  styles?: string[];
}

/** shell: a whole page, nav rail beside the main column. */
export function shell(o: ShellOptions): Html {
  const groups = o.nav.map(
    (g) => html`${g.heading ? html`<p class="ui-nav-heading">${g.heading}</p>` : ''}<ul>
${g.items.map(
  (i) =>
    html`<li><a href="${i.href}"${i.href === o.current ? html` aria-current="page"` : ''}>${i.label}${i.count !== undefined ? html`<span class="ui-nav-count">${i.count}</span>` : ''}</a></li>\n`,
)}</ul>\n`,
  );
  const crumbs = o.crumbs.map((c, i) =>
    i === o.crumbs.length - 1
      ? html`<li><span aria-current="page">${c.label}</span></li>`
      : html`<li>${c.href ? html`<a href="${c.href}">${c.label}</a>` : c.label}</li>`,
  );
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${o.title} · ${o.brand}</title>
<link rel="stylesheet" href="/_ui/ui.css">
<link rel="stylesheet" href="/_ui/dashboard.css">
${(o.styles ?? []).map((s) => html`<link rel="stylesheet" href="/_ui/${s}">\n`)}</head>
<body>
<a class="ui-visually-hidden dash-skip" href="#main">Skip to content</a>
<div class="ui-shell">
<nav class="ui-nav" aria-label="Main">
<p class="ui-nav-brand">${o.brand}</p>
${groups}</nav>
<header class="ui-topbar"><nav class="ui-breadcrumbs" aria-label="Breadcrumb"><ol>${crumbs}</ol></nav></header>
<main class="ui-main" id="main">
${o.body}
</main>
</div>
</body>
</html>
`;
}
