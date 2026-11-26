/**
 * Form pieces for the pages that write config: setup and schedules. Server-rendered, no client script.
 * Every form carries a per-workspace token, and the server also checks the Origin and Host headers,
 * so another site in the same browser cannot post to the dashboard.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { html, type Child, type Html } from '../html.ts';
import type { Store } from '../data.ts';

const tokens = new Map<string, string>();

/** The form token for this workspace. New per process, so a restart ends old forms. */
export function formToken(store: Store): string {
  let t = tokens.get(store.root);
  if (!t) {
    t = randomBytes(18).toString('base64url');
    tokens.set(store.root, t);
  }
  return t;
}

export function tokenOk(store: Store, given: string): boolean {
  const want = Buffer.from(formToken(store));
  const got = Buffer.from(given);
  return got.length === want.length && timingSafeEqual(got, want);
}

/** A posted form: one value per name, and every value for names that repeat (checkboxes). */
export interface Posted {
  get(name: string): string;
  all(name: string): string[];
}

export function parseForm(body: string): Posted {
  const q = new URLSearchParams(body);
  return { get: (n) => (q.get(n) ?? '').trim(), all: (n) => q.getAll(n).map((v) => v.trim()).filter(Boolean) };
}

export type Errors = Record<string, string | undefined>;
export const hasErrors = (e: Errors): boolean => Object.values(e).some(Boolean);

export function form(store: Store, action: string, body: Child, label: string): Html {
  return html`<form class="ui-form dash-form" method="post" action="${action}" aria-label="${label}" novalidate>
<input type="hidden" name="_token" value="${formToken(store)}">
${body}
</form>`;
}

/** A small form with only a button, for pause, resume and remove. */
export function actionForm(store: Store, action: string, label: string, variant: 'secondary' | 'ghost' | 'danger' = 'secondary', describedBy?: string, back?: string): Html {
  return html`<form class="dash-inline-form" method="post" action="${action}">
<input type="hidden" name="_token" value="${formToken(store)}">${back ? html`<input type="hidden" name="_back" value="${back}">` : ''}
<button class="ui-button" type="submit" data-variant="${variant}" data-size="sm"${describedBy ? html` aria-describedby="${describedBy}"` : ''}>${label}</button>
</form>`;
}

interface FieldOpts {
  name: string;
  label: string;
  value?: string;
  help?: Child;
  error?: string;
  type?: 'text' | 'url' | 'email';
  placeholder?: string;
  required?: boolean;
  mono?: boolean;
  /** Prefix for ids when one page shows the same form twice. */
  idPrefix?: string;
  autocomplete?: string;
  /** Needed only for some choices, so neither "optional" nor required is shown. */
  conditional?: boolean;
}

const fid = (o: { name: string; idPrefix?: string }) => `f-${o.idPrefix ? `${o.idPrefix}-` : ''}${o.name}`;

function described(o: FieldOpts): { attrs: Html; after: Html } {
  const id = fid(o);
  const ids = [o.help ? `${id}-help` : '', o.error ? `${id}-error` : ''].filter(Boolean).join(' ');
  return {
    attrs: html`${ids ? html` aria-describedby="${ids}"` : ''}${o.error ? html` aria-invalid="true"` : ''}${o.required ? html` aria-required="true"` : ''}`,
    after: html`${o.help ? html`<p class="ui-field-help" id="${id}-help">${o.help}</p>` : ''}${o.error ? html`<p class="ui-field-error" id="${id}-error">${o.error}</p>` : ''}`,
  };
}

const req = (o: { required?: boolean; conditional?: boolean }) => (o.required || o.conditional ? '' : html` <span class="ui-muted dash-optional">optional</span>`);

export function field(o: FieldOpts): Html {
  const d = described(o);
  return html`<div class="ui-field">
<label for="${fid(o)}">${o.label}${req(o)}</label>
<input class="ui-input${o.mono ? ' ui-mono' : ''}" id="${fid(o)}" name="${o.name}" type="${o.type ?? 'text'}" value="${o.value ?? ''}"${o.placeholder ? html` placeholder="${o.placeholder}"` : ''} autocomplete="${o.autocomplete ?? 'off'}" spellcheck="false"${d.attrs}>
${d.after}
</div>`;
}

export function textarea(o: FieldOpts & { rows?: number }): Html {
  const d = described(o);
  return html`<div class="ui-field">
<label for="${fid(o)}">${o.label}${req(o)}</label>
<textarea class="ui-input ui-mono" id="${fid(o)}" name="${o.name}" rows="${o.rows ?? 4}"${o.placeholder ? html` placeholder="${o.placeholder}"` : ''} spellcheck="false"${d.attrs}>${o.value ?? ''}</textarea>
${d.after}
</div>`;
}

export function select(o: FieldOpts & { options: { value: string; label: string }[] }): Html {
  const d = described(o);
  return html`<div class="ui-field">
<label for="${fid(o)}">${o.label}${req(o)}</label>
<select class="ui-input" id="${fid(o)}" name="${o.name}"${d.attrs}>
${o.options.map((x) => html`<option value="${x.value}"${x.value === o.value ? html` selected` : ''}>${x.label}</option>`)}
</select>
${d.after}
</div>`;
}

/** Radio choices drawn as a segmented control, in a fieldset with a legend. */
export function segmented(o: { name: string; legend: string; value: string; options: { value: string; label: string }[]; help?: Child; idPrefix?: string }): Html {
  const id = fid(o);
  return html`<fieldset class="ui-field dash-fieldset"${o.help ? html` aria-describedby="${id}-help"` : ''}>
<legend class="ui-label">${o.legend}</legend>
<div class="ui-segmented">
${o.options.map((x) => html`<label><input type="radio" name="${o.name}" value="${x.value}"${x.value === o.value ? html` checked` : ''}><span>${x.label}</span></label>`)}
</div>
${o.help ? html`<p class="ui-field-help" id="${id}-help">${o.help}</p>` : ''}
</fieldset>`;
}

export function checkboxes(o: { name: string; legend: string; values: string[]; options: { value: string; label: Child }[]; help?: Child; error?: string; idPrefix?: string; required?: boolean }): Html {
  const id = fid(o);
  const ids = [o.help ? `${id}-help` : '', o.error ? `${id}-error` : ''].filter(Boolean).join(' ');
  return html`<fieldset class="ui-field dash-fieldset" id="${id}"${ids ? html` aria-describedby="${ids}"` : ''}>
<legend class="ui-label">${o.legend}${req(o)}</legend>
<div class="dash-checks">
${o.options.map((x) => html`<label class="ui-check"><input type="checkbox" name="${o.name}" value="${x.value}"${o.values.includes(x.value) ? html` checked` : ''}>${x.label}</label>`)}
</div>
${o.help ? html`<p class="ui-field-help" id="${id}-help">${o.help}</p>` : ''}${o.error ? html`<p class="ui-field-error" id="${id}-error">${o.error}</p>` : ''}
</fieldset>`;
}

export function submit(label: string, cancel?: { label: string; href: string }): Html {
  return html`<div class="ui-row dash-form-actions">
<button class="ui-button" type="submit" data-variant="primary">${label}</button>
${cancel ? html`<a class="ui-button" data-variant="ghost" href="${cancel.href}">${cancel.label}</a>` : ''}
</div>`;
}

/** The summary at the top of a form that did not save, linking to each bad field. */
export function errorSummary(errors: Errors, labels: Record<string, string>, idPrefix?: string): Html {
  const bad = Object.entries(errors).filter(([, v]) => v);
  if (!bad.length) return html``;
  return html`<div class="ui-attention" role="alert" data-status="fail">
<p class="ui-attention-title">${bad.length === 1 ? 'One thing to fix before this can save' : `${bad.length} things to fix before this can save`}</p>
<ul class="dash-error-list">${bad.map(([k, v]) => html`<li><a href="#${fid({ name: k, idPrefix })}">${labels[k] ?? k}</a>: ${v}</li>`)}</ul>
</div>`;
}

/** A one-line notice after a save, read out by screen readers. */
export function saved(message: string | undefined): Html {
  return message ? html`<div class="ui-attention" role="status" data-status="pass"><p class="ui-attention-title">${message}</p></div>` : html``;
}
