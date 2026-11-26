/**
 * New test: a person writes the title, goal and steps in plain English, previews the markdown test
 * file the compiler reads, and saves it to qa/. No client script: Preview and Save post the form.
 */
import { button, empty, html, pageHeader, type Html } from '../html.ts';
import type { Store } from '../data.ts';
import { card, type Page } from '../layout.ts';
import { composeMarkdown, draftFlow, draftId, emptyDraft, lines, slug, TEST_DIR, type Draft, type DraftErrors } from './case-data.ts';
import { CASE_STYLES } from './cases.ts';

export interface NewTestOptions {
  draft?: Draft;
  errors?: DraftErrors;
  /** True once the person asked for a preview or tried to save. */
  previewed?: boolean;
  /** A save that failed for a reason outside the form, such as a disk error. */
  failure?: string;
}

const FIELD_ORDER: (keyof Draft)[] = ['title', 'id', 'goal', 'feature', 'tags', 'preconditions', 'steps', 'expectations'];

function field(name: keyof Draft, label: string, value: string, o: { errors: DraftErrors; help?: string; area?: boolean; cls?: string; placeholder?: string; list?: string; required?: boolean }): Html {
  const id = `new-${name}`;
  const err = o.errors[name];
  const described = [o.help ? `${id}-help` : '', err ? `${id}-error` : ''].filter(Boolean).join(' ');
  const attrs = html`${described ? html` aria-describedby="${described}"` : ''}${err ? html` aria-invalid="true"` : ''}${o.placeholder ? html` placeholder="${o.placeholder}"` : ''}${o.required ? html` required` : ''}`;
  const control = o.area
    ? html`<textarea class="ui-input${o.cls ? ` ${o.cls}` : ''}" id="${id}" name="${name}"${attrs}>${value}</textarea>`
    : html`<input class="ui-input" id="${id}" name="${name}" type="text" value="${value}" autocomplete="off"${o.list ? html` list="${o.list}"` : ''}${attrs}>`;
  return html`<div class="ui-field">
<label for="${id}">${label}</label>
${control}
${o.help ? html`<p class="ui-field-help" id="${id}-help">${o.help}</p>` : ''}
${err ? html`<p class="ui-field-error" id="${id}-error">${err}</p>` : ''}
</div>`;
}

function errorSummary(errors: DraftErrors, failure?: string): Html {
  const keys = FIELD_ORDER.filter((k) => errors[k]);
  if (!keys.length && !failure) return html``;
  return html`<div class="ui-attention case-errors" role="alert" data-status="fail">
<p class="ui-attention-title">${failure ? 'The test was not saved' : `Fix ${keys.length === 1 ? 'one thing' : `${keys.length} things`} before saving`}</p>
<div class="ui-attention-body">${failure ? html`<p>${failure}</p>` : html`<ul>${keys.map((k) => html`<li><a href="#new-${k}">${errors[k]}</a></li>`)}</ul>`}</div>
</div>`;
}

function preview(d: Draft, previewed: boolean): Html {
  const ready = d.title.trim() && lines(d.steps).length && lines(d.expectations).length;
  if (!previewed || !ready) {
    return card('Preview', empty('Nothing to preview yet', 'Write a title, the steps and what to expect, then select Preview. You see the exact file that goes into the repo.'));
  }
  const id = draftId(d) || 'untitled';
  const steps = lines(d.steps).length;
  const checks = lines(d.expectations).length;
  return card(
    'Preview',
    html`<div class="ui-card-body case-code-meta"><span class="ui-mono">${TEST_DIR}/${id}.qa.md</span><span>${steps} ${steps === 1 ? 'step' : 'steps'} · ${checks} ${checks === 1 ? 'check' : 'checks'} · flow ${draftFlow(d)}</span></div>
<pre class="case-code" data-wrap tabindex="0" aria-label="Markdown test preview"><code>${composeMarkdown(d)}</code></pre>
<p class="ui-card-body ui-muted">On its first passing run, kaas-qa records each step and compiles a plain Playwright spec to qa/specs/${id}.spec.ts.</p>`,
    html`<span class="ui-muted">What the compiler reads</span>`,
  );
}

export function newTestPage(store: Store, o: NewTestOptions = {}): Page {
  const d = o.draft ?? emptyDraft();
  const errors = o.errors ?? {};
  const flows = [...new Set(store.tests().map((t) => t.flow))].sort();
  const idHelp = d.title.trim() && !d.id.trim() ? `Also the spec file name. Leave it empty to use ${slug(d.title) || 'the title'}.` : 'Also the spec file name. Leave it empty to use the title.';
  const invalid = Object.keys(errors).length > 0 || !!o.failure;
  return {
    title: 'New test',
    section: '/cases',
    styles: CASE_STYLES,
    status: invalid ? 400 : undefined,
    crumbs: [{ label: 'Cases', href: '/cases' }, { label: 'New test' }],
    body: html`${pageHeader('New test', 'Describe what a person does and what they should see, in plain English. kaas-qa turns it into a Playwright spec.')}
${errorSummary(errors, o.failure)}
<div class="case-new">
<section class="ui-card" aria-labelledby="new-form-title">
<div class="ui-card-header"><h2 id="new-form-title">Write the test</h2></div>
<form class="ui-card-body ui-form" method="post" action="/cases/new" novalidate>
${field('title', 'Title', d.title, { errors, required: true, help: 'What a person does, in a few words. For example: A shopper pays by card.' })}
${field('goal', 'Goal', d.goal, { errors, area: true, help: 'Why this test exists, in a sentence or two. Optional.' })}
<div class="case-new-pair">
${field('feature', 'Feature', d.feature, { errors, list: 'new-flows', help: 'The flow this test covers. PR verdicts use it.' })}
${field('id', 'Test id', d.id, { errors, help: idHelp })}
</div>
<datalist id="new-flows">${flows.map((f) => html`<option value="${f}"></option>`)}</datalist>
${field('preconditions', 'Before it starts', d.preconditions, { errors, area: true, help: 'What must be true before step 1, one per line. For example: The cart is empty. Optional.' })}
${field('steps', 'Steps', d.steps, { errors, area: true, cls: 'case-steps', required: true, help: 'One step per line, the way you would tell a colleague. For example: Add the blue mug to the cart.' })}
${field('expectations', 'Expect', d.expectations, { errors, area: true, required: true, help: 'What should be true at the end, one per line. For example: The confirmation shows an order number.' })}
${field('tags', 'Tags', d.tags, { errors, help: 'Comma separated, like smoke, payments. Optional.' })}
<div class="case-new-actions">
<button class="ui-button" type="submit" name="intent" value="preview" data-variant="secondary">Preview</button>
<button class="ui-button" type="submit" name="intent" value="save" data-variant="primary">Save to ${TEST_DIR}/</button>
${button({ label: 'Cancel', href: '/cases', variant: 'ghost' })}
</div>
</form>
</section>
<div class="case-preview">${preview(d, !!o.previewed)}</div>
</div>`,
  };
}
