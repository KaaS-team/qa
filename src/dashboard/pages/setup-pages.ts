/**
 * First-run setup: the app URL, environments with test data overrides, test logins with TOTP, and the
 * test inbox. Each step is a server-rendered form that writes kaas-qa.config.json. Secret fields take
 * the name of an environment variable; a value that looks like a pasted secret is refused and never
 * shown back.
 */
import { attention, chip, empty, html, pageHeader, table, type Html, type Row } from '../html.ts';
import type { Store } from '../data.ts';
import { card, type Page } from '../layout.ts';
import { readMap } from './map-data.ts';
import { INBOX_ORIGIN_ENV, inboxKeyRefProblem } from '../../auth-data/index.ts';
import {
  checkRef,
  checkUrl,
  formatOverrides,
  ID,
  parseOverrides,
  readSetup,
  setupProgress,
  slug,
  writeSetup,
  type EnvironmentSetup,
  type LoginSetup,
  type ProjectSetup,
} from './setup-config.ts';
import { actionForm, checkboxes, errorSummary, field, form, hasErrors, saved, segmented, submit, textarea, type Errors, type Posted } from './setup-form.ts';

export type PostResult = { redirect: string } | { page: Page };

type StepId = 'app' | 'environments' | 'logins' | 'inbox';
const STEPS: { id: StepId; label: string; href: string; about: string }[] = [
  { id: 'app', label: 'App', href: '/setup/app', about: 'The name and address of the app under test.' },
  { id: 'environments', label: 'Environments', href: '/setup/environments', about: 'Where tests run, such as staging and production, each with its own data.' },
  { id: 'logins', label: 'Test logins', href: '/setup/logins', about: 'Accounts the tests sign in with, including two-factor codes.' },
  { id: 'inbox', label: 'Inbox', href: '/setup/inbox', about: 'Where sign-up, magic link and reset emails arrive during a test.' },
];

const SAVED: Record<string, string> = {
  app: 'App saved.',
  environment: 'Environment saved.',
  'environment-removed': 'Environment removed.',
  login: 'Test login saved.',
  'login-removed': 'Test login removed.',
  inbox: 'Inbox saved.',
  'inbox-removed': 'Inbox turned off.',
};

/** The step list across the top of every setup page. */
function stepper(setup: ProjectSetup, current: StepId | ''): Html {
  const done = new Map(setupProgress(setup).map((p) => [p.id, p.done]));
  return html`<nav class="dash-stepper" aria-label="Setup steps"><ol>
${STEPS.map(
  (s, i) => html`<li${done.get(s.id) ? html` data-done="true"` : ''}><a href="${s.href}"${s.id === current ? html` aria-current="step"` : ''}><span class="dash-stepper-n" aria-hidden="true">${done.get(s.id) ? '✓' : String(i + 1)}</span><span>${s.label}</span><span class="ui-visually-hidden">${done.get(s.id) ? ', done' : ', to do'}</span></a></li>`,
)}
</ol></nav>`;
}

function configError(error: string | undefined): Html {
  return error
    ? attention('The config file cannot be read', `${error} Fix the file by hand, then reload. Setup will not overwrite it until then.`, 'fail')
    : html``;
}

const nextAfter = (id: StepId): string => {
  const i = STEPS.findIndex((s) => s.id === id);
  return STEPS[i + 1]?.href ?? '/setup';
};

function frame(title: string, current: StepId, setup: ProjectSetup, error: string | undefined, sub: string, body: Html, status?: number): Page {
  const step = STEPS.find((s) => s.id === current);
  return {
    title: `${title} · Setup`,
    section: '/setup',
    crumbs: [{ label: 'Setup', href: '/setup' }, { label: step?.label ?? title }],
    status,
    body: html`${pageHeader(title, sub)}
${stepper(setup, current)}
${configError(error)}
${body}`,
  };
}

// ---- overview ----

export function setupPage(store: Store, q: (k: string) => string = () => ''): Page {
  const { setup, error } = readSetup(store.root);
  const progress = setupProgress(setup);
  const doneCount = progress.filter((p) => p.done).length;
  const next = STEPS.find((s) => !progress.find((p) => p.id === s.id)?.done);
  const summary = (id: StepId): Html => {
    switch (id) {
      case 'app':
        return setup.app ? html`<span class="dash-strong">${setup.app.name || 'Unnamed app'}</span> <span class="ui-mono ui-muted">${setup.app.url}</span>` : html`<span class="ui-muted">Not set</span>`;
      case 'environments':
        return setup.environments.length
          ? html`${setup.environments.map((e) => e.name).join(', ')}`
          : html`<span class="ui-muted">None yet</span>`;
      case 'logins':
        return setup.logins.length
          ? html`${setup.logins.length} ${setup.logins.length === 1 ? 'login' : 'logins'}${setup.logins.some((l) => l.totp_ref) ? ', two-factor on ' + setup.logins.filter((l) => l.totp_ref).length : ''}`
          : html`<span class="ui-muted">None yet</span>`;
      case 'inbox':
        return setup.inbox ? html`${setup.inbox.provider === 'mailpit' ? 'Mailpit' : 'HTTP endpoint'} <span class="ui-mono ui-muted">${setup.inbox.url}</span>` : html`<span class="ui-muted">Off</span>`;
    }
  };
  const list = html`<ol class="dash-setup-list">
${STEPS.map((s, i) => {
  const done = progress.find((p) => p.id === s.id)?.done ?? false;
  return html`<li class="ui-card"${done ? html` data-done="true"` : ''}>
<span class="dash-stepper-n" aria-hidden="true">${done ? '✓' : String(i + 1)}</span>
<div class="dash-setup-text">
<h2>${s.label}</h2>
<p class="ui-muted">${s.about}</p>
<p class="dash-setup-now">${summary(s.id)}</p>
</div>
<div class="dash-setup-side">${done ? chip('Done', 'pass') : chip('To do', 'wait')}<a class="ui-button" href="${s.href}" data-size="sm"${s === next ? html` data-variant="primary"` : ''}>${done ? 'Edit' : 'Start'}<span class="ui-visually-hidden"> ${s.label.toLowerCase()}</span></a></div>
</li>`;
})}
</ol>`;
  const header = pageHeader(
    doneCount === 0 ? 'Set up your project' : doneCount === STEPS.length ? 'Project setup' : 'Finish setting up',
    doneCount === STEPS.length
      ? html`All four steps are done. Changes are saved to <span class="ui-mono">kaas-qa.config.json</span> in your repo.`
      : html`${doneCount} of ${STEPS.length} steps done. Each step writes <span class="ui-mono">kaas-qa.config.json</span>, so you can review it in a pull request.`,
    next ? html`<a class="ui-button" data-variant="primary" href="${next.href}">${doneCount === 0 ? 'Start with your app' : `Continue: ${next.label.toLowerCase()}`}</a>` : html`<a class="ui-button" href="/map">Open the app map</a>`,
  );
  return {
    title: 'Setup',
    section: '/setup',
    crumbs: [{ label: 'Setup' }],
    body: html`${header}
${configError(error)}
${saved(SAVED[q('saved')])}
<div class="dash-progress" role="img" aria-label="${doneCount} of ${STEPS.length} setup steps done"><span data-of="${STEPS.length}" data-done="${doneCount}"></span></div>
${list}`,
  };
}

// ---- app ----

export function setupAppPage(store: Store, q: (k: string) => string, posted?: { form: Posted; errors: Errors }): Page {
  const { setup, error } = readSetup(store.root);
  const v = (k: 'name' | 'url') => (posted ? posted.form.get(k) : (setup.app?.[k] ?? ''));
  const e = posted?.errors ?? {};
  const body = card(
    'Your app',
    html`<div class="ui-card-body">${form(
      store,
      '/setup/app',
      html`${errorSummary(e, { name: 'App name', url: 'App URL' })}
${field({ name: 'name', label: 'App name', value: v('name'), placeholder: 'Acme Shop', help: 'Shown in the dashboard and in pull request comments.', error: e.name })}
${field({ name: 'url', label: 'App URL', type: 'url', value: v('url'), placeholder: 'https://app.example.com', required: true, mono: true, help: 'The address tests open first. Use the production URL here, and add staging or previews as environments next.', error: e.url })}
${submit(setup.app ? 'Save' : 'Save and continue', { label: 'Back to setup', href: '/setup' })}`,
      'App',
    )}</div>`,
  );
  return frame('App', 'app', setup, error, 'Tell kaas-qa where your app lives.', html`${saved(SAVED[q('saved')])}${body}`, posted ? 400 : undefined);
}

export function postSetupApp(store: Store, f: Posted): PostResult {
  const name = f.get('name');
  const url = f.get('url');
  const errors: Errors = { url: checkUrl(url), name: name.length > 80 ? 'Keep the name under 80 characters.' : undefined };
  if (hasErrors(errors)) return { page: setupAppPage(store, () => '', { form: f, errors }) };
  const first = !readSetup(store.root).setup.app;
  writeSetup(store.root, { app: { name, url: url.replace(/\/+$/, '') } });
  return { redirect: first ? '/setup/environments?saved=app' : '/setup/app?saved=app' };
}

// ---- environments ----

export function setupEnvironmentsPage(store: Store, q: (k: string) => string, posted?: { form: Posted; errors: Errors }): Page {
  const { setup, error } = readSetup(store.root);
  const editing = setup.environments.find((x) => x.id === (posted ? posted.form.get('id') : q('edit')));
  const overrides = setup.data.environments ?? {};
  const rows: Row[] = setup.environments.map((x) => {
    const n = Object.values(overrides[x.id] ?? {}).reduce((s, kv) => s + Object.keys(kv).length, 0);
    return {
      cells: [
        html`<span class="dash-strong">${x.name}</span> ${x.default ? chip('Default', 'info') : ''}`,
        html`<span class="ui-mono">${x.url}</span>`,
        { content: n ? `${n} ${n === 1 ? 'value' : 'values'}` : html`<span class="ui-muted">None</span>`, wide: true },
        {
          actions: true,
          content: html`<div class="ui-row dash-row-actions"><a class="ui-button" data-variant="ghost" data-size="sm" href="/setup/environments?edit=${encodeURIComponent(x.id)}#environment-form">Edit<span class="ui-visually-hidden"> ${x.name}</span></a>${actionForm(store, `/setup/environments/${encodeURIComponent(x.id)}/remove`, 'Remove', 'ghost', undefined)}</div>`,
        },
      ],
    };
  });
  const e = posted?.errors ?? {};
  const val = (k: string, fallback: string) => (posted ? posted.form.get(k) : fallback);
  const dataSets = Object.keys(setup.data.sets);
  const list = card(
    'Environments',
    table(
      'Environments',
      [{ label: 'Name' }, { label: 'URL' }, { label: 'Data overrides', wide: true }, { label: 'Actions', actions: true }],
      rows,
      empty('No environments yet', setup.app ? `Add the places your tests run. Start with ${setup.app.url} or a staging copy.` : 'Add the places your tests run, such as staging and production.'),
    ),
  );
  const prefillUrl = !setup.environments.length && setup.app ? setup.app.url : '';
  const editForm = html`<section class="ui-card" id="environment-form" aria-labelledby="environment-form-title">
<div class="ui-card-header"><h2 id="environment-form-title">${editing ? `Edit ${editing.name}` : 'Add an environment'}</h2></div>
<div class="ui-card-body">${form(
    store,
    '/setup/environments',
    html`${editing ? html`<input type="hidden" name="id" value="${editing.id}">` : ''}
${errorSummary(e, { name: 'Name', url: 'URL', overrides: 'Data overrides' })}
<div class="dash-form-pair">
${field({ name: 'name', label: 'Name', value: val('name', editing?.name ?? (prefillUrl ? 'Production' : '')), placeholder: 'Staging', required: true, error: e.name })}
${field({ name: 'url', label: 'URL', type: 'url', value: val('url', editing?.url ?? prefillUrl), placeholder: 'https://staging.example.com', required: true, mono: true, error: e.url })}
</div>
<label class="ui-check"><input type="checkbox" name="default" value="yes"${(posted ? posted.form.get('default') === 'yes' : (editing?.default ?? !setup.environments.length)) ? html` checked` : ''}>Run here when no environment is named</label>
${textarea({
  name: 'overrides',
  label: 'Data overrides',
  rows: 4,
  value: val('overrides', formatOverrides(editing ? overrides[editing.id] : undefined)),
  placeholder: 'signup.name = Ada Staging',
  help: html`One per line as <span class="ui-mono">set.key = value</span>. Tests read them as <span class="ui-mono">{{data.set.key}}</span>.${dataSets.length ? html` Data sets in config: ${dataSets.map((s, i) => html`${i ? ', ' : ''}<span class="ui-mono">${s}</span>`)}.` : ''} Keep passwords out of here and use a test login instead.`,
  error: e.overrides,
})}
${submit(editing ? 'Save changes' : 'Add environment', editing ? { label: 'Cancel', href: '/setup/environments' } : undefined)}`,
    editing ? `Edit ${editing.name}` : 'Add an environment',
  )}</div>
</section>`;
  const cont = setup.environments.length
    ? html`<div class="ui-row dash-continue"><a class="ui-button" data-variant="primary" href="${nextAfter('environments')}">Continue to test logins</a></div>`
    : html``;
  return frame(
    'Environments',
    'environments',
    setup,
    error,
    'Each environment is a URL to test against. Its data overrides replace test data values only there.',
    html`${saved(SAVED[q('saved')])}<div class="ui-stack" data-gap="lg">${list}${editForm}</div>${cont}`,
    posted ? 400 : undefined,
  );
}

export function postSetupEnvironment(store: Store, f: Posted): PostResult {
  const { setup } = readSetup(store.root);
  const name = f.get('name');
  const url = f.get('url');
  const editId = f.get('id');
  const editing = setup.environments.find((x) => x.id === editId);
  const id = editing?.id ?? slug(name);
  const parsed = parseOverrides(f.get('overrides'));
  const errors: Errors = {
    name: !name ? 'Enter a name.' : !ID.test(id) ? 'Use letters and numbers in the name.' : !editing && setup.environments.some((x) => x.id === id) ? 'An environment with this name already exists.' : undefined,
    url: checkUrl(url),
    overrides: parsed.badLine ? `Line ${parsed.badLine} is not in the form set.key = value.` : undefined,
  };
  if (hasErrors(errors)) return { page: setupEnvironmentsPage(store, () => '', { form: f, errors }) };
  const isDefault = f.get('default') === 'yes';
  const env: EnvironmentSetup = { id, name, url: url.replace(/\/+$/, ''), ...(isDefault ? { default: true } : {}) };
  let envs = editing ? setup.environments.map((x) => (x.id === id ? env : x)) : [...setup.environments, env];
  if (isDefault) envs = envs.map((x) => (x.id === id ? x : { id: x.id, name: x.name, url: x.url }));
  const envData = { ...(setup.data.environments ?? {}) };
  if (Object.keys(parsed.value).length) envData[id] = parsed.value;
  else delete envData[id];
  writeSetup(store.root, { environments: envs, data: { sets: setup.data.sets, ...(Object.keys(envData).length ? { environments: envData } : {}) } });
  return { redirect: '/setup/environments?saved=environment' };
}

export function postRemoveEnvironment(store: Store, id: string): PostResult | undefined {
  const { setup } = readSetup(store.root);
  if (!setup.environments.some((x) => x.id === id)) return undefined;
  const envData = { ...(setup.data.environments ?? {}) };
  delete envData[id];
  writeSetup(store.root, {
    environments: setup.environments.filter((x) => x.id !== id),
    logins: setup.logins.map((l) => (l.environments ? { ...l, environments: l.environments.filter((x) => x !== id) } : l)),
    data: { sets: setup.data.sets, ...(Object.keys(envData).length ? { environments: envData } : {}) },
  });
  return { redirect: '/setup/environments?saved=environment-removed' };
}

// ---- logins ----

export function setupLoginsPage(store: Store, q: (k: string) => string, posted?: { form: Posted; errors: Errors }): Page {
  const { setup, error } = readSetup(store.root);
  const editing = setup.logins.find((x) => x.id === (posted ? posted.form.get('id') : q('edit')));
  const envName = (id: string) => setup.environments.find((x) => x.id === id)?.name ?? id;
  const rows: Row[] = setup.logins.map((l) => ({
    cells: [
      html`<span class="dash-strong">${l.persona}</span>`,
      html`<span class="ui-mono">${l.secret_ref}</span>`,
      l.totp_ref ? html`${chip('On', 'pass')} <span class="ui-mono ui-muted">${l.totp_ref}</span>` : html`<span class="ui-muted">Off</span>`,
      { content: l.email ? html`<span class="ui-mono">${l.email}</span>` : html`<span class="ui-muted">None</span>`, wide: true },
      { content: l.environments?.length ? l.environments.map(envName).join(', ') : 'All', wide: true },
      {
        actions: true,
        content: html`<div class="ui-row dash-row-actions"><a class="ui-button" data-variant="ghost" data-size="sm" href="/setup/logins?edit=${encodeURIComponent(l.id)}#login-form">Edit<span class="ui-visually-hidden"> ${l.persona}</span></a>${actionForm(store, `/setup/logins/${encodeURIComponent(l.id)}/remove`, 'Remove', 'ghost')}</div>`,
      },
    ],
  }));
  // Logins exploration found that setup does not know yet, offered as one-click prefills.
  const map = readMap(store);
  const found = (map.knowledge?.logins ?? []).filter((k) => !setup.logins.some((l) => l.id === k.id || l.secret_ref === k.secret_ref));
  const e = posted?.errors ?? {};
  const val = (k: string, fallback: string) => (posted ? posted.form.get(k) : fallback);
  const pre = { persona: q('persona'), ref: q('ref') };
  const list = card(
    'Test logins',
    table(
      'Test logins',
      [{ label: 'Persona' }, { label: 'Credentials from' }, { label: 'Two-factor' }, { label: 'Email', wide: true }, { label: 'Environments', wide: true }, { label: 'Actions', actions: true }],
      rows,
      empty('No test logins yet', 'Add an account for each kind of user your tests sign in as, such as a shopper and an admin.'),
    ),
  );
  const foundNote = found.length
    ? attention(
        'Exploration found sign-in pages',
        `Found ${found.map((k) => `${k.persona} (${k.secret_ref})`).join(', ')}. Add ${found.length === 1 ? 'it' : 'them'} so tests can sign in.`,
        'info',
        { label: `Add ${found[0]?.persona ?? ''}`, href: `/setup/logins?persona=${encodeURIComponent(found[0]?.persona ?? '')}&ref=${encodeURIComponent(found[0]?.secret_ref ?? '')}#login-form`, size: 'sm' },
      )
    : html``;
  const envOptions = setup.environments.map((x) => ({ value: x.id, label: x.name }));
  const loginForm = html`<section class="ui-card" id="login-form" aria-labelledby="login-form-title">
<div class="ui-card-header"><h2 id="login-form-title">${editing ? `Edit ${editing.persona}` : 'Add a test login'}</h2></div>
<div class="ui-card-body">${form(
    store,
    '/setup/logins',
    html`${editing ? html`<input type="hidden" name="id" value="${editing.id}">` : ''}
${errorSummary(e, { persona: 'Persona', secret_ref: 'Credentials variable', totp_ref: 'Two-factor variable', email: 'Email address' })}
${field({ name: 'persona', label: 'Persona', value: val('persona', editing?.persona ?? pre.persona), placeholder: 'Shopper', required: true, help: 'Who this account is. Tests name it, for example "sign in as the shopper".', error: e.persona })}
${field({
  name: 'secret_ref',
  label: 'Credentials variable',
  value: e.secret_ref ? '' : val('secret_ref', editing?.secret_ref ?? pre.ref),
  placeholder: 'QA_SHOPPER_LOGIN',
  required: true,
  mono: true,
  help: 'The name of the CI secret or environment variable that holds the username and password. kaas-qa reads it at run time and never stores it.',
  error: e.secret_ref,
})}
${field({
  name: 'totp_ref',
  label: 'Two-factor variable',
  value: e.totp_ref ? '' : val('totp_ref', editing?.totp_ref ?? ''),
  placeholder: 'QA_SHOPPER_TOTP',
  mono: true,
  help: 'For accounts behind an authenticator app. The variable holds the base32 setup key, and kaas-qa makes a fresh six digit code at each sign-in.',
  error: e.totp_ref,
})}
${field({ name: 'email', label: 'Email address', type: 'email', value: val('email', editing?.email ?? ''), placeholder: 'qa+shopper@inbox.example.com', mono: true, help: 'The address this account gets mail at, read through the inbox step.', error: e.email })}
${envOptions.length ? checkboxes({ name: 'environments', legend: 'Works on', values: posted ? posted.form.all('environments') : (editing?.environments ?? []), options: envOptions, help: 'Leave all unticked when the account exists everywhere.' }) : ''}
${submit(editing ? 'Save changes' : 'Add test login', editing ? { label: 'Cancel', href: '/setup/logins' } : undefined)}`,
    editing ? `Edit ${editing.persona}` : 'Add a test login',
  )}</div>
</section>`;
  const cont = setup.logins.length
    ? html`<div class="ui-row dash-continue"><a class="ui-button" data-variant="primary" href="${nextAfter('logins')}">Continue to the inbox</a></div>`
    : html``;
  return frame(
    'Test logins',
    'logins',
    setup,
    error,
    'Accounts your tests sign in with. Only the names of the secrets are saved, never the secrets.',
    html`${saved(SAVED[q('saved')])}${foundNote}<div class="ui-stack" data-gap="lg">${list}${loginForm}</div>${cont}`,
    posted ? 400 : undefined,
  );
}

export function postSetupLogin(store: Store, f: Posted): PostResult {
  const { setup } = readSetup(store.root);
  const persona = f.get('persona');
  const editing = setup.logins.find((x) => x.id === f.get('id'));
  const id = editing?.id ?? slug(persona);
  const secretRef = f.get('secret_ref');
  const totpRef = f.get('totp_ref');
  const email = f.get('email');
  const envs = f.all('environments').filter((x) => setup.environments.some((y) => y.id === x));
  const errors: Errors = {
    persona: !persona ? 'Enter a persona.' : !ID.test(id) ? 'Use letters and numbers in the persona.' : !editing && setup.logins.some((x) => x.id === id) ? 'A login for this persona already exists.' : undefined,
    secret_ref: checkRef(secretRef, true),
    totp_ref: checkRef(totpRef, false) ?? (totpRef && totpRef === secretRef ? 'Use a separate variable for the two-factor key.' : undefined),
    email: email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? 'Enter an email address, like qa+shopper@inbox.example.com.' : undefined,
  };
  if (hasErrors(errors)) return { page: setupLoginsPage(store, () => '', { form: f, errors }) };
  const login: LoginSetup = { id, persona, secret_ref: secretRef, ...(totpRef ? { totp_ref: totpRef } : {}), ...(email ? { email } : {}), ...(envs.length ? { environments: envs } : {}) };
  writeSetup(store.root, { logins: editing ? setup.logins.map((x) => (x.id === id ? login : x)) : [...setup.logins, login] });
  return { redirect: '/setup/logins?saved=login' };
}

export function postRemoveLogin(store: Store, id: string): PostResult | undefined {
  const { setup } = readSetup(store.root);
  if (!setup.logins.some((x) => x.id === id)) return undefined;
  writeSetup(store.root, { logins: setup.logins.filter((x) => x.id !== id) });
  return { redirect: '/setup/logins?saved=login-removed' };
}

// ---- inbox ----

export function setupInboxPage(store: Store, q: (k: string) => string, posted?: { form: Posted; errors: Errors }): Page {
  const { setup, error } = readSetup(store.root);
  const e = posted?.errors ?? {};
  const val = (k: 'provider' | 'url' | 'header_ref' | 'address', fallback: string) => (posted ? posted.form.get(k) : fallback);
  const provider = val('provider', setup.inbox?.provider ?? 'mailpit');
  const address = setup.inbox?.address ?? 'qa+{persona}@inbox.example.com';
  const example = address.replace('{persona}', setup.logins[0]?.id ?? 'shopper');
  const body = html`<div class="dash-split dash-split-even">
<section class="ui-card" aria-labelledby="inbox-form-title">
<div class="ui-card-header"><h2 id="inbox-form-title">Test inbox</h2>${setup.inbox ? chip('On', 'pass') : chip('Off')}</div>
<div class="ui-card-body">${form(
    store,
    '/setup/inbox',
    html`${errorSummary(e, { url: 'Inbox URL', header_ref: 'Auth header variable', address: 'Address pattern' })}
${segmented({
  name: 'provider',
  legend: 'Provider',
  value: provider === 'http' ? 'http' : 'mailpit',
  options: [
    { value: 'mailpit', label: 'Mailpit' },
    { value: 'http', label: 'HTTP endpoint' },
  ],
  help: 'Mailpit catches mail locally or in Docker. An HTTP endpoint is any service that returns the latest emails for an address as JSON.',
})}
${field({ name: 'url', label: 'Inbox URL', type: 'url', value: val('url', setup.inbox?.url ?? ''), placeholder: 'http://localhost:8025', required: true, mono: true, help: html`For Mailpit, its base URL. For an HTTP endpoint, put <span class="ui-mono">{to}</span> where the address goes.`, error: e.url })}
${field({ name: 'header_ref', label: 'Auth header variable', value: e.header_ref ? '' : val('header_ref', setup.inbox?.header_ref ?? ''), placeholder: 'KAAS_QA_INBOX_TOKEN', mono: true, help: `HTTP endpoint only. The variable that holds the access key. The key is sent only to the origin in ${INBOX_ORIGIN_ENV}, set where tests run.`, error: e.header_ref })}
${field({ name: 'address', label: 'Address pattern', value: val('address', setup.inbox?.address ?? ''), placeholder: 'qa+{persona}@inbox.example.com', mono: true, help: html`Test users sign up with this address. <span class="ui-mono">{persona}</span> becomes the login id.`, error: e.address })}
${submit(setup.inbox ? 'Save' : 'Turn on inbox', { label: 'Back to setup', href: '/setup' })}`,
    'Test inbox',
  )}${setup.inbox ? html`<div class="dash-danger-zone">${actionForm(store, '/setup/inbox/remove', 'Turn off inbox', 'danger')}</div>` : ''}</div>
</section>
${card(
  'Use it in a test',
  html`<div class="ui-card-body ui-stack">
<p>Write the step in plain English. kaas-qa waits for the email, finds the link and opens it.</p>
<pre class="dash-code ui-mono"><code>1. Sign up with ${example}
2. Open the latest email to ${example} and click the confirm link
3. Sign in as the ${setup.logins[0]?.persona.toLowerCase() ?? 'shopper'}</code></pre>
<p class="ui-muted">Codes sent by text message use the SMS provider, and two-factor codes come from the test login.</p>
</div>`,
)}
</div>`;
  return frame('Inbox', 'inbox', setup, error, 'An inbox lets tests finish sign-up, magic link and password reset flows.', html`${saved(SAVED[q('saved')])}${body}`, posted ? 400 : undefined);
}

export function postSetupInbox(store: Store, f: Posted): PostResult {
  const provider = f.get('provider') === 'http' ? 'http' : 'mailpit';
  const url = f.get('url');
  const headerRef = f.get('header_ref');
  const address = f.get('address');
  const errors: Errors = {
    url: checkUrl(url, { template: provider === 'http' }) ?? (provider === 'http' && !url.includes('{to}') ? 'Put {to} in the URL where the address goes.' : undefined),
    header_ref: checkRef(headerRef, false) ?? (provider === 'http' && headerRef ? inboxKeyRefProblem(headerRef) : undefined),
    address: address && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address.replace('{persona}', 'x')) ? 'Enter an address, like qa+{persona}@inbox.example.com.' : undefined,
  };
  if (hasErrors(errors)) return { page: setupInboxPage(store, () => '', { form: f, errors }) };
  writeSetup(store.root, { inbox: { provider, url, ...(headerRef && provider === 'http' ? { header_ref: headerRef } : {}), ...(address ? { address } : {}) } });
  return { redirect: '/setup?saved=inbox' };
}

export function postRemoveInbox(store: Store): PostResult {
  writeSetup(store.root, { inbox: undefined });
  return { redirect: '/setup/inbox?saved=inbox-removed' };
}

export { SAVED };
