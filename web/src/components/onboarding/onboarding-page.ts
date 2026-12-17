// The Get started page script: fetch /api/v1/apps, mark each step done, next or todo, and fill the progress bar
// and what was found (the app, its environments, the repo). The view logic is shared with Applications in model.ts.
import { getJson } from '../../lib/api.ts';
import { appsView, repoLine, type AppsBody } from '../apps/model.ts';

const root = document.querySelector<HTMLElement>('[data-onboarding]');

function setText(sel: string, text: string): void {
  const node = root?.querySelector(sel);
  if (node) node.textContent = text;
}

if (root) {
  void getJson<unknown>('apps').then((r) => {
    const view = appsView(r);
    if (view.kind === 'error') {
      const problem = root.querySelector<HTMLElement>('[data-problem]')!;
      problem.hidden = false;
      setText('[data-problem-title]', view.title);
      setText('[data-problem-message]', view.message);
      return;
    }
    for (const s of view.steps) {
      const li = root.querySelector<HTMLElement>(`[data-step="${s.id}"]`);
      if (li) li.dataset.stepState = s.state;
    }
    const bar = root.querySelector<HTMLProgressElement>('[data-progress]')!;
    bar.max = view.progress.total;
    bar.value = view.progress.done;
    setText('[data-progress-label]', view.progress.label);
    root.querySelector<HTMLElement>('[data-all-done]')!.hidden = view.progress.done !== view.progress.total;

    const body = (r.ok ? r.data : undefined) as AppsBody | undefined;
    const app = body?.apps[0];
    if (app) setText('[data-found-app]', `${app.name} at ${new URL(app.url).host}`);
    if (app?.environments.length) setText('[data-found-envs]', app.environments.map((e) => e.name).join(', '));
    const repo = repoLine(body?.repo ?? null);
    setText('[data-found-repo]', repo.label);
    const chip = root.querySelector<HTMLElement>('[data-found-repo-status]')!;
    chip.className = `qa-chip dot ${repo.tone}`;
    chip.textContent = repo.status;
  });
}
