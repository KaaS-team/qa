/**
 * The mobile run view: each case with its steps as a filmstrip of screenshots, and the latest screenshot large in a
 * phone frame. Polls GET /api/v1/mobile/runs/:id every few seconds while the run is going, and stops when it ends.
 */
import { getJson } from '../../lib/api.ts';
import { $, chip, h, when } from './dom.ts';
import { POLL_MS, currentShot, duration, runIdFrom, runLabel, shouldPoll, toneOf, type CaseView, type RunDetail } from './model.ts';

const picked = new Map<string, number>();
let timer: ReturnType<typeof setTimeout> | undefined;

function caseCard(runId: string, c: CaseView): HTMLElement {
  const shot = currentShot(c, picked.get(c.test_id));
  const screen = shot?.screenshot
    ? h('img', { class: 'mb-shot', src: shot.screenshot, alt: `Step ${shot.index + 1}: ${shot.text}` })
    : h('div', { class: 'mb-noshot' }, c.status === 'queued' ? 'Waiting for the device' : 'No screenshot yet');
  const strip = h(
    'ol',
    { class: 'mb-steps' },
    ...c.steps.map((s) => {
      const on = shot?.index === s.index;
      const btn = h(
        'button',
        { type: 'button', class: `mb-step${on ? ' mb-on' : ''}`, 'aria-pressed': on ? 'true' : 'false', disabled: !s.screenshot },
        s.screenshot ? h('img', { src: s.screenshot, alt: '', loading: 'lazy' }) : h('span', { class: 'mb-thumb-none' }),
        h('span', { class: 'mb-step-text' }, `${s.index + 1}. ${s.text}`),
        h('span', { class: 'mb-meta' }, duration(s.duration_ms)),
      );
      btn.addEventListener('click', () => {
        picked.set(c.test_id, s.index);
        void load(runId, false);
      });
      return h('li', {}, btn);
    }),
  );
  return h(
    'section',
    { class: 'mb-case', 'aria-label': c.test_id },
    h('header', { class: 'mb-case-head' }, h('h2', {}, c.test_id), chip(c.status, toneOf(c.status)), h('span', { class: 'mb-meta' }, duration(c.duration_ms))),
    c.message ? h('p', { class: 'mb-message' }, c.message) : null,
    c.steps.length || c.status === 'queued' || c.status === 'running'
      ? h('div', { class: 'mb-case-body' }, h('figure', { class: 'mb-phone' }, screen, shot ? h('figcaption', {}, `Step ${shot.index + 1}`) : null), c.steps.length ? strip : h('p', { class: 'mb-meta' }, 'No steps recorded yet.'))
      : h('p', { class: 'mb-meta' }, 'No steps were recorded for this case.'),
  );
}

function render(d: RunDetail): void {
  const l = runLabel(d.run);
  $('mb-run-head').replaceChildren(
    h('h2', {}, d.run.id),
    chip(l.label, l.tone),
    h('span', { class: 'mb-meta' }, `${d.run.target} · started ${when(d.run.started_at)} · ${d.run.passed}/${d.run.total} passed`),
  );
  $('mb-cases').replaceChildren(...d.cases.map((c) => caseCard(d.run.id, c)));
  $('mb-live').textContent = d.run.running ? 'Live: refreshing every few seconds.' : '';
}

async function load(id: string, schedule = true): Promise<void> {
  const res = await getJson<RunDetail>(`mobile/runs/${encodeURIComponent(id)}`);
  const status = $('mb-status');
  if (!res.ok) {
    status.textContent = res.status === 404 ? `No mobile run ${id}.` : res.message;
    status.hidden = false;
    if (schedule && res.status !== 404) timer = setTimeout(() => void load(id), POLL_MS * 2);
    return;
  }
  status.hidden = true;
  render(res.data);
  if (timer) clearTimeout(timer);
  if (shouldPoll(res.data)) timer = setTimeout(() => void load(id), POLL_MS);
}

const id = runIdFrom(location.search);
if (id) void load(id);
else {
  const status = $('mb-status');
  status.textContent = 'Open a run from the Mobile page.';
  status.hidden = false;
}
