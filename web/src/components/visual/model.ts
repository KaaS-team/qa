/**
 * Visual review state with no DOM: the shapes `/api/v1/visual` returns, the filters, tones and wording the page
 * uses. `review.ts` draws with these; test/web-visual.test.ts runs them under Node.
 */
export type ReviewStatus = 'changed' | 'new' | 'match';
export type TriageLabel = 'intended' | 'bug' | 'noise';
export type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'mute';
export type ImageKind = 'baseline' | 'actual' | 'diff';

export interface ReviewStep {
  step: string;
  status: ReviewStatus;
  triage?: { label: TriageLabel; reason: string };
  finding?: { id: string; run_id: string; severity: string; title: string; detail?: string; status: string };
  has: Record<ImageKind, boolean>;
  approve: string;
}

export interface ReviewList {
  steps: ReviewStep[];
  counts: Record<ReviewStatus | TriageLabel | 'untriaged', number>;
}

export interface ReviewDetail {
  step: ReviewStep;
  images: Partial<Record<ImageKind, string>>;
  tooLarge: ImageKind[];
}

export const FILTERS = [
  { id: 'todo', label: 'To review' },
  { id: 'bug', label: 'Bug' },
  { id: 'intended', label: 'Intended' },
  { id: 'noise', label: 'Noise' },
  { id: 'untriaged', label: 'Not triaged' },
  { id: 'new', label: 'New' },
  { id: 'all', label: 'All' },
] as const;
export type FilterId = (typeof FILTERS)[number]['id'];

export const VIEWS = [
  { id: 'side', label: 'Side by side' },
  { id: 'overlay', label: 'Overlay' },
  { id: 'diff', label: 'Diff' },
] as const;
export type ViewId = (typeof VIEWS)[number]['id'];

/** `todo` is every step a person has to decide on: changed or new. */
export function matches(s: ReviewStep, filter: FilterId): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'todo':
      return s.status !== 'match';
    case 'new':
      return s.status === 'new';
    case 'untriaged':
      return s.status === 'changed' && !s.triage;
    default:
      return s.status === 'changed' && s.triage?.label === filter;
  }
}

export function filterSteps(steps: ReviewStep[], filter: FilterId): ReviewStep[] {
  return steps.filter((s) => matches(s, filter));
}

export function filterCount(list: ReviewList, filter: FilterId): number {
  return filterSteps(list.steps, filter).length;
}

/** The chip a step shows: its triage label when changed, else its status. A bug is the only red. */
export function chipFor(s: ReviewStep): { text: string; tone: Tone } {
  if (s.status === 'new') return { text: 'New', tone: 'info' };
  if (s.status === 'match') return { text: 'Matches', tone: 'ok' };
  if (!s.triage) return { text: 'Not triaged', tone: 'warn' };
  const tone: Record<TriageLabel, Tone> = { bug: 'bad', intended: 'info', noise: 'mute' };
  const text: Record<TriageLabel, string> = { bug: 'Bug', intended: 'Intended', noise: 'Noise' };
  return { text: text[s.triage.label], tone: tone[s.triage.label] };
}

/** The finding as one line: its title as a sentence, then the run and severity. */
export function findingLine(f: { title: string; run_id: string; severity: string }): string {
  const title = f.title.trim();
  return `${/[.!?]$/.test(title) ? title : `${title}.`} Run ${f.run_id}, severity ${f.severity}.`;
}

/** One line under the step name: why it is in the list. */
export function why(s: ReviewStep): string {
  if (s.status === 'new') return 'No baseline yet. Approve to make this screenshot the baseline.';
  if (s.status === 'match') return 'Matches its baseline.';
  if (s.triage) return s.triage.reason;
  return s.finding?.detail ?? 'Differs from its baseline.';
}

/** The views a step can show: side by side needs a baseline, overlay needs both, diff needs the diff image. */
export function viewsFor(d: Pick<ReviewDetail, 'images'>): ViewId[] {
  const { baseline, actual, diff } = d.images;
  const out: ViewId[] = [];
  if (baseline || actual) out.push('side');
  if (baseline && actual) out.push('overlay');
  if (diff) out.push('diff');
  return out;
}

/** The view to open: the one asked for when the step has it, else the first it has. */
export function pickView(d: Pick<ReviewDetail, 'images'>, wanted: ViewId): ViewId | undefined {
  const views = viewsFor(d);
  return views.includes(wanted) ? wanted : views[0];
}

/** Slider value 0 to 100 into an opacity for the actual screenshot over the baseline. */
export function overlayOpacity(value: number | string): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0.5;
  return Math.min(100, Math.max(0, n)) / 100;
}

export function summary(c: ReviewList['counts']): string {
  const todo = c.changed + c.new;
  if (todo === 0) return 'Every screenshot matches its baseline.';
  const parts = [`${c.changed} changed`, `${c.new} new`];
  if (c.bug) parts.push(`${c.bug} triaged as bug`);
  return `${todo} to review: ${parts.join(', ')}.`;
}

/** The page reads the open step from `#step=<name>` so a link points at one step. */
export function stepFromHash(hash: string): string | undefined {
  const m = /^#step=(.+)$/.exec(hash);
  if (!m) return undefined;
  try {
    return decodeURIComponent(m[1] as string);
  } catch {
    return undefined;
  }
}

export const stepHash = (step: string): string => `#step=${encodeURIComponent(step)}`;
