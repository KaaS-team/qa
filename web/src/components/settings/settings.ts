// Fills the Settings page from /api/v1/settings/project. Builds nodes with createElement and textContent only, so a
// config value cannot inject markup. Secrets are write only: the page shows where each one lives and whether it is set.
import { getJson } from '../../lib/api.ts';
import { howToSet, integrationRows, modelRows, observabilityRows, routeRows, secretStatus, spend, type ProjectSettings, type Row } from './view.ts';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

function rows(list: Row[]): HTMLElement {
  const dl = el('dl', 'rows');
  for (const r of list) {
    const div = el('div', 'row');
    div.append(el('dt', '', r.label));
    const dd = el('dd', r.tone ? `tone tone-${r.tone}` : '', r.value);
    div.append(dd);
    dl.append(div);
  }
  return dl;
}

function fill(id: string, ...nodes: Node[]): void {
  const box = document.querySelector<HTMLElement>(`[data-settings="${id}"]`);
  if (box) box.replaceChildren(...nodes);
}

function render(s: ProjectSettings): void {
  const m = s.models;
  const cap = spend(m);
  const meter = el('div', `meter tone-${cap.tone}`);
  if (cap.percent !== null) {
    const bar = el('progress', 'bar');
    bar.max = 100;
    bar.value = cap.percent;
    bar.setAttribute('aria-label', 'Spend against the cap');
    meter.append(bar);
  }
  const prices = el('ul', 'prices');
  for (const p of m.prices) prices.append(el('li', '', `${p.model}: $${p.input_per_mtok} in, $${p.output_per_mtok} out per million tokens`));
  fill('models', rows(modelRows(m)), meter, el('h3', '', 'Routing per step'), rows(routeRows(m)), ...(m.prices.length ? [el('h3', '', 'Prices'), prices] : []));

  const obs: Node[] = [rows(observabilityRows(s.observability))];
  const host = s.observability.langfuse.host;
  if (host) {
    const a = el('a', 'link', 'Open Langfuse');
    a.href = host;
    a.rel = 'noreferrer noopener';
    a.target = '_blank';
    obs.push(a, el('p', 'note', 'Each run is one trace. Open a run to jump to its trace.'));
  }
  fill('observability', ...obs);

  fill('integrations', rows(integrationRows(s.integrations)));

  if (s.secrets.length === 0) fill('secrets', el('p', 'note', 'No secrets are named in the config yet.'));
  else {
    const list = el('ul', 'secrets');
    for (const x of s.secrets) {
      const li = el('li', 'secret');
      const head = el('div', 'head');
      head.append(el('span', 'name', x.label));
      const st = secretStatus(x);
      head.append(el('span', `chip tone-${st.tone}`, st.text));
      li.append(head, el('code', 'ref', `${x.key} = ${x.ref}`), el('p', 'note', howToSet(x)));
      list.append(li);
    }
    fill('secrets', list);
  }

  const warn = document.querySelector<HTMLElement>('[data-settings="warnings"]');
  if (warn) {
    warn.hidden = s.warnings.length === 0 && !s.error;
    const items = s.warnings.map((w) => el('li', '', `${w} holds a secret in the config file. Move it to a file and name the file instead.`));
    warn.replaceChildren(...(s.error ? [el('p', '', s.error)] : []), ...(items.length ? [el('ul', '', undefined)] : []));
    warn.querySelector('ul')?.append(...items);
  }
}

async function main(): Promise<void> {
  const r = await getJson<ProjectSettings>('settings/project');
  const status = document.querySelector<HTMLElement>('[data-settings="status"]');
  if (!r.ok) {
    if (status) status.textContent = r.status === 401 || r.status === 403 ? 'You need settings access to see this page.' : r.message;
    return;
  }
  if (status) {
    status.textContent = r.data.exists ? '' : 'No kaas-qa.config.json yet, so these are the defaults.';
    status.hidden = r.data.exists;
  }
  render(r.data);
}

void main();
