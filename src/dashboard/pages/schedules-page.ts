/**
 * Schedules and monitors over .kaas-qa/schedules.json: the list with each next run, a form to create
 * one, a detail page, and pause, resume and remove. A monitor is a schedule that alerts on its first
 * failure. Times are UTC, like the cron line.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { chip, empty, html, pageHeader, stat, table, type Html, type Row } from '../html.ts';
import { runOutcome, type Schedule, type Store } from '../data.ts';
import { card, when, type Page } from '../layout.ts';
import { STATE_DIR } from '../../runner/run.ts';
import { checkUrl, ID, readSetup, slug } from './setup-config.ts';
import { actionForm, checkboxes, errorSummary, field, form, hasErrors, saved, segmented, select, submit, type Errors, type Posted } from './setup-form.ts';
import type { PostResult } from './setup-pages.ts';
import { describeCron, nextRun, nextRuns, parseCron } from './schedules-cron.ts';

export interface ScheduleEntry extends Schedule {
  /** The setup environment the target URL came from, when there was one. */
  environment?: string;
}

const file = (root: string) => join(root, STATE_DIR, 'schedules.json');

/** Reads the file as written, keeping fields this page does not know, or an error when it is broken. */
function readRaw(root: string): { items: Record<string, unknown>[]; error?: string } {
  const path = file(root);
  if (!existsSync(path)) return { items: [] };
  try {
    const v: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!Array.isArray(v)) return { items: [], error: 'The schedules file is not a list.' };
    return { items: v.filter((x) => x && typeof x === 'object') as Record<string, unknown>[] };
  } catch {
    return { items: [], error: 'The schedules file is not valid JSON.' };
  }
}

function writeRaw(root: string, items: Record<string, unknown>[]): void {
  const path = file(root);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, `${JSON.stringify(items, null, 2)}\n`);
  renameSync(`${path}.tmp`, path);
}

const isEntry = (s: Record<string, unknown>): boolean => typeof s.id === 'string' && typeof s.cron === 'string';

function entries(store: Store): ScheduleEntry[] {
  return store.schedules().map((s) => ({ ...s, tests: Array.isArray(s.tests) ? s.tests : [], enabled: s.enabled !== false }));
}

const MINUTE = 60e3;
/** "in 3 min", "in 2 h 5 min", "in 4 days". */
export function until(at: Date, now: Date): string {
  const ms = at.getTime() - now.getTime();
  if (ms < MINUTE) return 'in under a minute';
  const min = Math.round(ms / MINUTE);
  if (min < 60) return `in ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `in ${h} h${min % 60 ? ` ${min % 60} min` : ''}`;
  const d = Math.round(h / 24);
  return `in ${d} ${d === 1 ? 'day' : 'days'}`;
}

function errorNote(error?: string): Html {
  return error
    ? html`<div class="ui-attention" role="alert" data-status="fail"><p class="ui-attention-title">Schedules cannot be read</p><p class="ui-attention-body">${error} Fix ${STATE_DIR}/schedules.json by hand, then reload. Nothing here will overwrite it until then.</p></div>`
    : html``;
}

function targetLabel(store: Store, s: ScheduleEntry): Html {
  const { setup } = readSetup(store.root);
  const env = setup.environments.find((e) => e.id === s.environment) ?? setup.environments.find((e) => e.url === s.target_url);
  return env ? html`<span class="dash-strong">${env.name}</span><span class="ui-mono ui-muted dash-sub">${s.target_url}</span>` : html`<span class="ui-mono">${s.target_url}</span>`;
}

const SAVED: Record<string, string> = {
  created: 'Schedule created.',
  paused: 'Schedule paused. It will not run until you resume it.',
  resumed: 'Schedule resumed.',
  removed: 'Schedule removed.',
};

export function schedulesListPage(store: Store, q: (k: string) => string, now: Date = new Date()): Page {
  const { error } = readRaw(store.root);
  const list = entries(store);
  const runs = store.runs().filter((r) => r.trigger === 'schedule');
  const upcoming = list
    .filter((s) => s.enabled)
    .map((s) => ({ s, at: nextRun(s.cron, now) }))
    .filter((x): x is { s: ScheduleEntry; at: Date } => !!x.at)
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  const soonest = upcoming[0];
  const rows: Row[] = list.map((s) => {
    const last = runs.find((r) => r.target_url === s.target_url);
    const o = last ? runOutcome(last) : undefined;
    const at = s.enabled ? nextRun(s.cron, now) : undefined;
    return {
      status: s.enabled ? o?.status : undefined,
      cells: [
        html`<a class="dash-strong" href="/schedules/${encodeURIComponent(s.id)}">${s.name}</a>`,
        s.kind === 'monitor' ? chip('Monitor', 'info') : chip('Schedule'),
        html`${describeCron(s.cron)}<span class="ui-mono ui-muted dash-sub">${s.cron}</span>`,
        { content: targetLabel(store, s), wide: true },
        { content: String(s.tests.length), num: true, wide: true },
        s.enabled ? (at ? html`<span class="dash-nowrap">${when(at.toISOString())}</span><span class="ui-muted dash-sub">${until(at, now)}</span>` : html`<span class="ui-muted">Never</span>`) : chip('Paused'),
        { content: last && o ? html`<a href="/runs/${encodeURIComponent(last.id)}">${o.label}</a><span class="ui-muted dash-sub">${when(last.started_at)}</span>` : html`<span class="ui-muted">Not run yet</span>`, wide: true },
        {
          actions: true,
          content: error
            ? ''
            : actionForm(store, `/schedules/${encodeURIComponent(s.id)}/${s.enabled ? 'pause' : 'resume'}`, s.enabled ? 'Pause' : 'Resume', 'secondary', `sched-${s.id}`),
        },
      ],
    };
  });
  // Name each pause button by its schedule for screen readers.
  const names = html`<div hidden>${list.map((s) => html`<span id="sched-${s.id}">${s.name}</span>`)}</div>`;
  const active = list.filter((s) => s.enabled).length;
  return {
    title: 'Schedules',
    section: '/schedules',
    crumbs: [{ label: 'Schedules' }],
    body: html`${pageHeader('Schedules and monitors', 'Runs on a timer, in UTC. A monitor alerts on its first failure.', error ? undefined : html`<a class="ui-button" data-variant="primary" href="/schedules/new">New schedule</a>`)}
${errorNote(error)}
${saved(SAVED[q('saved')])}
${list.length
  ? html`<div class="ui-grid">
${stat('Active', String(active), `${list.length - active} paused`, active ? 'pass' : undefined)}
${stat('Next run', soonest ? when(soonest.at.toISOString()) : '–', soonest ? `${soonest.s.name}, ${until(soonest.at, now)}` : 'Nothing is scheduled')}
${stat('Monitors', String(list.filter((s) => s.kind === 'monitor').length), 'Alert on first failure')}
</div>`
  : ''}
${card(
  'All schedules',
  html`${table(
    'Schedules and monitors',
    [{ label: 'Name' }, { label: 'Kind' }, { label: 'When (UTC)' }, { label: 'Target', wide: true }, { label: 'Tests', wide: true, num: true }, { label: 'Next run' }, { label: 'Last run', wide: true }, { label: 'Actions', actions: true }],
    rows,
    empty('No schedules yet', 'Run your tests every night, or watch a key flow every few minutes with a monitor.', error ? undefined : { label: 'Create a schedule', href: '/schedules/new' }),
  )}${names}`,
)}`,
  };
}

export function scheduleDetailPage(store: Store, id: string, q: (k: string) => string, now: Date = new Date()): Page | undefined {
  const s = entries(store).find((x) => x.id === id);
  if (!s) return undefined;
  const { error } = readRaw(store.root);
  const tests = new Map(store.tests().map((t) => [t.id, t.title]));
  const runs = store.runs().filter((r) => r.trigger === 'schedule' && r.target_url === s.target_url);
  const next = s.enabled ? nextRuns(s.cron, now, 5) : [];
  const runRows: Row[] = runs.slice(0, 10).map((r) => {
    const o = runOutcome(r);
    return { status: o.status, cells: [html`<a href="/runs/${encodeURIComponent(r.id)}">${r.id}</a>`, chip(o.label, o.status), when(r.started_at)] };
  });
  return {
    title: `${s.name} · Schedules`,
    section: '/schedules',
    crumbs: [{ label: 'Schedules', href: '/schedules' }, { label: s.name }],
    body: html`${pageHeader(
      s.name,
      html`${s.kind === 'monitor' ? chip('Monitor', 'info') : chip('Schedule')} ${s.enabled ? chip('On', 'pass') : chip('Paused')} ${describeCron(s.cron)}, UTC`,
      error ? undefined : html`${actionForm(store, `/schedules/${encodeURIComponent(s.id)}/${s.enabled ? 'pause' : 'resume'}`, s.enabled ? 'Pause' : 'Resume', 'secondary', undefined, 'detail')}`,
    )}
${errorNote(error)}
${saved(SAVED[q('saved')])}
<div class="dash-split">
${card(
  'Details',
  html`<div class="ui-card-body"><dl class="dash-facts">
<dt>When</dt><dd>${describeCron(s.cron)} <span class="ui-mono ui-muted">${s.cron}</span></dd>
<dt>Target</dt><dd>${targetLabel(store, s)}</dd>
<dt>On failure</dt><dd>${s.kind === 'monitor' ? 'Alert on the first failed run' : 'Open an issue for each failed test'}</dd>
<dt>Tests</dt><dd>${s.tests.length ? html`<ul class="dash-plain-list">${s.tests.map((t) => html`<li><a href="/cases/${encodeURIComponent(t)}">${tests.get(t) ?? t}</a></li>`)}</ul>` : html`<span class="ui-muted">All tests</span>`}</dd>
</dl></div>`,
)}
<div class="ui-stack">
${card(
  'Next runs',
  s.enabled
    ? next.length
      ? html`<ol class="dash-plain-list dash-next-runs">${next.map((d) => html`<li><span class="ui-num">${when(d.toISOString())}</span> <span class="ui-muted">${until(d, now)}</span></li>`)}</ol>`
      : empty('No upcoming runs', 'This cron line never matches in the next year.')
    : empty('Paused', 'Resume the schedule to see its next runs.'),
)}
${card('Recent runs', table('Recent runs', [{ label: 'Run' }, { label: 'Result' }, { label: 'Started' }], runRows, empty('Not run yet', 'Runs started by this schedule show here.')))}
${error ? '' : html`<div class="dash-danger-zone">${actionForm(store, `/schedules/${encodeURIComponent(s.id)}/remove`, 'Remove schedule', 'danger')}</div>`}
</div>
</div>`,
  };
}

// ---- create ----

const FREQS = [
  { value: 'every-15', label: 'Every 15 min' },
  { value: 'hourly', label: 'Hourly' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekdays', label: 'Weekdays' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'custom', label: 'Cron' },
];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** The cron line a form choice means, or an error. */
export function cronFor(freq: string, time: string, day: string, custom: string): { cron?: string; error?: { field: string; message: string } } {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(time);
  const needsTime = freq === 'daily' || freq === 'weekdays' || freq === 'weekly';
  if (needsTime && !m) return { error: { field: 'time', message: 'Enter a time like 03:00, in UTC.' } };
  const h = Number(m?.[1] ?? 0);
  const mi = Number(m?.[2] ?? 0);
  switch (freq) {
    case 'every-15':
      return { cron: '*/15 * * * *' };
    case 'hourly':
      return { cron: '0 * * * *' };
    case 'daily':
      return { cron: `${mi} ${h} * * *` };
    case 'weekdays':
      return { cron: `${mi} ${h} * * 1-5` };
    case 'weekly': {
      const d = DAYS.indexOf(day);
      if (d < 0) return { error: { field: 'day', message: 'Pick a day.' } };
      return { cron: `${mi} ${h} * * ${d}` };
    }
    case 'custom':
      return parseCron(custom) ? { cron: custom.trim().split(/\s+/).join(' ') } : { error: { field: 'cron', message: 'Enter five fields: minute, hour, day of month, month and day of week.' } };
    default:
      return { error: { field: 'freq', message: 'Pick how often.' } };
  }
}

export function scheduleNewPage(store: Store, posted?: { form: Posted; errors: Errors }): Page {
  const { setup } = readSetup(store.root);
  const { error } = readRaw(store.root);
  const tests = store.tests();
  const f = posted?.form;
  const e = posted?.errors ?? {};
  const v = (k: string, d: string) => (f ? f.get(k) : d);
  const defaultEnv = setup.environments.find((x) => x.default) ?? setup.environments[0];
  const envOptions = [...setup.environments.map((x) => ({ value: x.id, label: `${x.name} (${x.url})` })), { value: 'other', label: 'Another URL' }];
  const body = html`${errorSummary(e, { name: 'Name', time: 'Time', day: 'Day', cron: 'Cron line', environment: 'Run against', url: 'URL', tests: 'Tests' })}
<div class="dash-form-pair">
${field({ name: 'name', label: 'Name', value: v('name', ''), placeholder: 'Nightly smoke', required: true, error: e.name })}
${segmented({
  name: 'kind',
  legend: 'Kind',
  value: v('kind', 'schedule'),
  options: [
    { value: 'schedule', label: 'Schedule' },
    { value: 'monitor', label: 'Monitor' },
  ],
  help: 'A monitor alerts on its first failure, for flows that must always work.',
})}
</div>
${segmented({ name: 'freq', legend: 'How often', value: v('freq', 'daily'), options: FREQS, help: 'Times are UTC.' })}
<div class="dash-form-trio">
${field({ name: 'time', label: 'Time (UTC)', value: v('time', '03:00'), placeholder: '03:00', mono: true, help: 'For daily, weekdays and weekly.', error: e.time, conditional: true })}
${select({ name: 'day', label: 'Day', value: v('day', 'Monday'), options: DAYS.map((d) => ({ value: d, label: d })), help: 'For weekly.', error: e.day, conditional: true })}
${field({ name: 'cron', label: 'Cron line', value: v('cron', ''), placeholder: '0 3 * * *', mono: true, help: 'For Cron. Five fields.', error: e.cron, conditional: true })}
</div>
<div class="dash-form-pair">
${select({ name: 'environment', label: 'Run against', required: true, value: v('environment', defaultEnv?.id ?? 'other'), options: envOptions, help: setup.environments.length ? 'An environment from setup, or another URL.' : html`Add environments in <a href="/setup/environments">setup</a> to pick them here.`, error: e.environment })}
${field({ name: 'url', label: 'Other URL', type: 'url', value: v('url', ''), placeholder: 'https://staging.example.com', mono: true, help: 'Only when Run against is Another URL.', error: e.url, conditional: true })}
</div>
${tests.length
  ? checkboxes({
      name: 'tests',
      legend: 'Tests',
      values: f ? f.all('tests') : tests.filter((t) => t.tags.includes('smoke')).map((t) => t.id),
      options: tests.map((t) => ({ value: t.id, label: html`${t.title} <span class="ui-mono ui-muted">${t.id}</span>` })),
      help: 'Tests tagged smoke are ticked to start.',
      error: e.tests,
      required: true,
    })
  : html`<p class="ui-muted">No tests in qa/ yet. Write one first, then schedule it.</p>`}
${submit('Create schedule', { label: 'Cancel', href: '/schedules' })}`;
  return {
    title: 'New schedule · Schedules',
    section: '/schedules',
    crumbs: [{ label: 'Schedules', href: '/schedules' }, { label: 'New schedule' }],
    status: posted ? 400 : undefined,
    body: html`${pageHeader('New schedule', 'Pick what runs, where and how often.')}
${errorNote(error)}
<section class="ui-card" aria-labelledby="new-schedule-title"><div class="ui-card-header"><h2 id="new-schedule-title">Schedule</h2></div><div class="ui-card-body">${error ? empty('Cannot add a schedule', 'Fix the schedules file first.') : form(store, '/schedules', body, 'New schedule')}</div></section>`,
  };
}

export function postSchedule(store: Store, f: Posted, now: Date = new Date()): PostResult {
  const { items, error } = readRaw(store.root);
  if (error) return { page: scheduleNewPage(store) };
  const { setup } = readSetup(store.root);
  const name = f.get('name');
  let id = slug(name);
  const taken = new Set(items.map((x) => String(x.id)));
  for (let n = 2; taken.has(id); n++) id = `${slug(name).slice(0, 36)}-${n}`;
  const c = cronFor(f.get('freq'), f.get('time'), f.get('day'), f.get('cron'));
  const envId = f.get('environment');
  const env = setup.environments.find((x) => x.id === envId);
  const url = env ? env.url : f.get('url');
  const known = new Set(store.tests().map((t) => t.id));
  const tests = f.all('tests').filter((t) => known.has(t));
  const errors: Errors = {
    name: !name ? 'Enter a name.' : !ID.test(id) ? 'Use letters and numbers in the name.' : name.length > 80 ? 'Keep the name under 80 characters.' : undefined,
    ...(c.error ? { [c.error.field]: c.error.message } : {}),
    environment: !env && envId !== 'other' ? 'Pick an environment.' : undefined,
    url: env ? undefined : checkUrl(url),
    tests: known.size && !tests.length ? 'Tick at least one test.' : undefined,
  };
  if (!c.error && c.cron && !nextRun(c.cron, now)) errors.cron = 'This cron line never matches in the next year.';
  if (hasErrors(errors)) return { page: scheduleNewPage(store, { form: f, errors }) };
  const entry: ScheduleEntry = {
    id,
    name,
    kind: f.get('kind') === 'monitor' ? 'monitor' : 'schedule',
    cron: c.cron as string,
    target_url: url.replace(/\/+$/, ''),
    tests,
    enabled: true,
    ...(env ? { environment: env.id } : {}),
  };
  writeRaw(store.root, [...items, entry as unknown as Record<string, unknown>]);
  return { redirect: `/schedules/${encodeURIComponent(id)}?saved=created` };
}

/** Pause, resume or remove. Undefined when the schedule does not exist. */
export function postScheduleAction(store: Store, id: string, action: string, back = ''): PostResult | undefined {
  const { items, error } = readRaw(store.root);
  if (error) return undefined;
  const i = items.findIndex((x) => isEntry(x) && x.id === id);
  if (i < 0) return undefined;
  if (action === 'remove') {
    writeRaw(store.root, items.filter((_, n) => n !== i));
    return { redirect: '/schedules?saved=removed' };
  }
  if (action !== 'pause' && action !== 'resume') return undefined;
  const next = items.map((x, n) => (n === i ? { ...x, enabled: action === 'resume' } : x));
  writeRaw(store.root, next);
  const done = action === 'pause' ? 'paused' : 'resumed';
  return { redirect: back === 'detail' ? `/schedules/${encodeURIComponent(id)}?saved=${done}` : `/schedules?saved=${done}` };
}
