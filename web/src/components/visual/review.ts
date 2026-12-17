/**
 * The Visual review page in the browser: loads `/api/v1/visual`, lists the steps to review, and opens one step with
 * side-by-side, overlay and diff views of its screenshots, its triage label and the command that approves it. Builds
 * the DOM with createElement and textContent only, so nothing from the API is parsed as HTML.
 */
import { getJson } from '../../lib/api.ts';
import {
  FILTERS,
  VIEWS,
  chipFor,
  filterCount,
  filterSteps,
  overlayOpacity,
  pickView,
  stepFromHash,
  stepHash,
  summary,
  viewsFor,
  why,
  type FilterId,
  type ImageKind,
  type ReviewDetail,
  type ReviewList,
  type ReviewStep,
  type ViewId,
} from './model.ts';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function chip(s: ReviewStep): HTMLElement {
  const c = chipFor(s);
  return el('span', `vr-chip t-${c.tone}`, c.text);
}

const root = document.querySelector<HTMLElement>('[data-visual-review]');
if (root) void start(root);

async function start(host: HTMLElement): Promise<void> {
  const status = host.querySelector<HTMLElement>('[data-vr-status]')!;
  const filters = host.querySelector<HTMLElement>('[data-vr-filters]')!;
  const list = host.querySelector<HTMLElement>('[data-vr-list]')!;
  const detail = host.querySelector<HTMLElement>('[data-vr-detail]')!;
  const empty = host.querySelector<HTMLElement>('[data-vr-empty]')!;
  const body = host.querySelector<HTMLElement>('[data-vr-body]')!;

  const res = await getJson<ReviewList>('visual');
  if (!res.ok) {
    status.textContent = `${res.message} Start the dashboard with kaas-qa dashboard, then reload.`;
    status.classList.add('vr-error');
    return;
  }
  const data = res.data;
  if (data.steps.length === 0) {
    status.textContent = 'No screenshots yet. Run kaas-qa coverage visual compare after a test run.';
    return;
  }
  status.textContent = summary(data.counts);
  empty.hidden = true;
  body.hidden = false;

  let filter: FilterId = filterCount(data, 'todo') > 0 ? 'todo' : 'all';
  let view: ViewId = 'side';
  let opacity = 0.5;
  let current: string | undefined = stepFromHash(location.hash);

  const drawFilters = (): void => {
    filters.replaceChildren(
      ...FILTERS.filter((f) => f.id === 'all' || f.id === 'todo' || filterCount(data, f.id) > 0).map((f) => {
        const b = el('button', 'vr-filter', `${f.label} ${filterCount(data, f.id)}`);
        b.type = 'button';
        b.setAttribute('aria-pressed', String(f.id === filter));
        b.addEventListener('click', () => {
          filter = f.id;
          drawFilters();
          drawList();
        });
        return b;
      }),
    );
  };

  const drawList = (): void => {
    const shown = filterSteps(data.steps, filter);
    list.replaceChildren(
      ...shown.map((s) => {
        const li = el('li');
        const a = el('a', 'vr-item');
        a.href = stepHash(s.step);
        if (s.step === current) a.setAttribute('aria-current', 'true');
        const head = el('span', 'vr-item-head');
        head.append(el('span', 'vr-name', s.step), chip(s));
        a.append(head, el('span', 'vr-why', why(s)));
        li.append(a);
        return li;
      }),
    );
    if (!current || !data.steps.some((s) => s.step === current)) {
      const first = shown[0];
      if (first) void open(first.step);
    }
  };

  const figure = (kind: ImageKind, src: string | undefined, label: string): HTMLElement => {
    const f = el('figure', 'vr-fig');
    if (src) {
      const img = el('img');
      img.src = src;
      img.alt = `${label} screenshot`;
      f.append(img);
    } else f.append(el('div', 'vr-missing', kind === 'baseline' ? 'No baseline' : 'Not available'));
    f.append(el('figcaption', undefined, label));
    return f;
  };

  const drawStage = (stage: HTMLElement, d: ReviewDetail): void => {
    const v = pickView(d, view);
    const { baseline, actual, diff } = d.images;
    if (v === 'side') {
      const g = el('div', 'vr-side');
      g.append(figure('baseline', baseline, 'Baseline'), figure('actual', actual, 'Actual'));
      stage.replaceChildren(g);
    } else if (v === 'overlay') {
      const wrap = el('div', 'vr-overlay');
      const under = el('img', 'vr-under');
      under.src = baseline!;
      under.alt = 'Baseline screenshot';
      const over = el('img', 'vr-over');
      over.src = actual!;
      over.alt = 'Actual screenshot over the baseline';
      // CSSOM, not a style attribute, so the CSP allows it.
      over.style.opacity = String(opacity);
      wrap.append(under, over);
      const label = el('label', 'vr-slider');
      const range = el('input');
      range.type = 'range';
      range.min = '0';
      range.max = '100';
      range.value = String(Math.round(opacity * 100));
      range.addEventListener('input', () => {
        opacity = overlayOpacity(range.value);
        over.style.opacity = String(opacity);
      });
      label.append(el('span', undefined, 'Baseline'), range, el('span', undefined, 'Actual'));
      stage.replaceChildren(wrap, label);
    } else if (v === 'diff') {
      stage.replaceChildren(figure('diff', diff, 'Changed pixels in red over the baseline'));
    } else {
      stage.replaceChildren(el('p', 'vr-missing', 'No screenshots to show for this step.'));
    }
  };

  const drawDetail = (d: ReviewDetail): void => {
    const s = d.step;
    const head = el('header', 'vr-detail-head');
    const title = el('div', 'vr-title');
    title.append(el('h2', undefined, s.step), chip(s));
    head.append(title, el('p', 'vr-why', why(s)));
    if (s.finding) head.append(el('p', 'vr-meta', `${s.finding.title} Run ${s.finding.run_id}, severity ${s.finding.severity}.`));

    const tabs = el('div', 'vr-tabs');
    tabs.setAttribute('role', 'group');
    tabs.setAttribute('aria-label', 'Compare view');
    const have = viewsFor(d);
    const active = pickView(d, view);
    for (const v of VIEWS) {
      const b = el('button', 'vr-tab', v.label);
      b.type = 'button';
      b.disabled = !have.includes(v.id);
      b.setAttribute('aria-pressed', String(v.id === active));
      b.addEventListener('click', () => {
        view = v.id;
        drawDetail(d);
      });
      tabs.append(b);
    }
    const stage = el('div', 'vr-stage');
    drawStage(stage, d);

    const parts: HTMLElement[] = [head, tabs, stage];
    if (d.tooLarge.length) parts.push(el('p', 'vr-meta', `Too large to show here: ${d.tooLarge.join(', ')}. Open them in the visual folder.`));

    if (s.status !== 'match') {
      const box = el('section', 'vr-approve');
      box.append(el('h3', undefined, 'Approve as the new baseline'));
      box.append(el('p', 'vr-meta', 'The web app is read only. Run this in the repository, then reload. It copies the actual screenshot over the baseline and resolves the finding.'));
      const row = el('div', 'vr-cmd');
      const code = el('code', undefined, s.approve);
      const copy = el('button', 'vr-copy', 'Copy');
      copy.type = 'button';
      copy.addEventListener('click', () => {
        void navigator.clipboard?.writeText(s.approve).then(
          () => (copy.textContent = 'Copied'),
          () => (copy.textContent = 'Select and copy'),
        );
      });
      row.append(code, copy);
      box.append(row);
      parts.push(box);
    }
    detail.replaceChildren(...parts);
  };

  async function open(step: string): Promise<void> {
    current = step;
    for (const a of list.querySelectorAll<HTMLAnchorElement>('.vr-item')) {
      if (a.hash === stepHash(step)) a.setAttribute('aria-current', 'true');
      else a.removeAttribute('aria-current');
    }
    detail.replaceChildren(el('p', 'vr-meta', 'Loading screenshots...'));
    const r = await getJson<ReviewDetail>(`visual/${encodeURIComponent(step)}`);
    if (current !== step) return;
    if (!r.ok) {
      detail.replaceChildren(el('p', 'vr-error', r.message));
      return;
    }
    drawDetail(r.data);
  }

  window.addEventListener('hashchange', () => {
    const s = stepFromHash(location.hash);
    if (s && s !== current) void open(s);
  });

  drawFilters();
  drawList();
  if (current && data.steps.some((s) => s.step === current)) void open(current);
}
