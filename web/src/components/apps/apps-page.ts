// The Applications page script: fetch /api/v1/apps once, work out the view in model.ts, then draw it.
import { getJson } from '../../lib/api.ts';
import { el, showState } from '../shell/dom.ts';
import { APPS_PATH, appsView, type AppCard, type AppsView, type RepoLine } from './model.ts';

function envTable(app: AppCard): HTMLElement {
  if (app.envs.length === 0) {
    return el(
      'div',
      { class: 'app-none' },
      el('p', {}, 'Tests need somewhere to run. Add staging, production or a preview URL.'),
      el('a', { class: 'qa-btn', href: '/setup/environments' }, 'Add an environment'),
    );
  }
  const rows = app.envs.map((e) =>
    el(
      'tr',
      {},
      el('th', { scope: 'row' }, e.name, e.isDefault ? el('span', { class: 'qa-chip info' }, 'Default') : null),
      el('td', {}, el('a', { class: 'qa-link qa-mono', href: e.url, rel: 'noreferrer noopener', target: '_blank' }, e.host)),
      el('td', { class: 'qa-mono env-id' }, e.id),
    ),
  );
  return el(
    'table',
    { class: 'envs' },
    el('caption', { class: 'vh' }, `Environments of ${app.name}`),
    el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, 'Environment'), el('th', { scope: 'col' }, 'URL'), el('th', { scope: 'col', class: 'env-id' }, 'Id'))),
    el('tbody', {}, ...rows),
  );
}

function appItem(app: AppCard, repo: RepoLine): HTMLElement {
  return el(
    'li',
    { class: 'qa-card app-card', 'data-app': app.id },
    el(
      'div',
      { class: 'app-head' },
      el('span', { class: 'app-mark', 'aria-hidden': 'true' }, app.name.slice(0, 1).toUpperCase()),
      el(
        'div',
        { class: 'app-title' },
        el('h2', {}, app.name),
        el('a', { class: 'qa-link qa-mono', href: app.url, rel: 'noreferrer noopener', target: '_blank' }, app.host),
      ),
      el('span', { class: 'qa-chip' }, app.envSummary),
    ),
    envTable(app),
    el(
      'div',
      { class: 'app-foot' },
      el('span', { class: 'app-repo' }, 'Repo ', el('span', { class: 'qa-mono' }, repo.label)),
      el('span', { class: `qa-chip dot ${repo.tone}` }, repo.status),
      el('a', { class: 'qa-link app-edit', href: '/setup/environments' }, 'Edit environments'),
    ),
  );
}

function draw(root: HTMLElement, view: AppsView): void {
  showState(root, view.kind);
  if (view.kind === 'error') {
    root.querySelector('[data-error-title]')!.textContent = view.title;
    root.querySelector('[data-error-message]')!.textContent = view.message;
    return;
  }
  if (view.kind === 'empty') return;
  const banner = root.querySelector<HTMLElement>('[data-banner]')!;
  banner.hidden = view.onboardingDone;
  if (!view.onboardingDone) {
    const next = view.steps.find((s) => s.state === 'next');
    banner.querySelector('[data-banner-progress]')!.textContent = view.progress.label;
    banner.querySelector('[data-banner-next]')!.textContent = next ? `Next: ${next.label.toLowerCase()}.` : '';
  }
  root.querySelector('[data-list]')!.replaceChildren(...view.apps.map((a) => appItem(a, view.repo)));
}

const root = document.querySelector<HTMLElement>('[data-apps]');
if (root) void getJson<unknown>(APPS_PATH).then((r) => draw(root, appsView(r)));
