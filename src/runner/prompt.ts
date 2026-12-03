/** Builds the model prompt for one action and parses the reply. Deterministic, so recordings replay. */
import type { TestV1 } from '../contracts/index.ts';
import type { Action, Snapshot } from './types.ts';

export const SYSTEM = [
  'You drive a web browser to run one plain-English QA test, one action at a time.',
  'Reply with one JSON object and nothing else.',
  'Actions: {"action":"goto","path":"/x"}, {"action":"click","ref":"e1"}, {"action":"fill","ref":"e1","value":"..."},',
  '{"action":"press","ref":"e1","key":"Enter"}, {"action":"select","ref":"e1","value":"..."}, {"action":"check","ref":"e1"},',
  '{"action":"uncheck","ref":"e1"}, {"action":"expect_visible","ref":"e1"}, {"action":"expect_text","ref":"e1","text":"..."},',
  '{"action":"expect_url","contains":"/path"}, {"action":"done"}.',
  'Pick refs from the snapshot only. Reply done when the current item is finished.',
  'For an expectation, use an expect_ action, then done.',
].join('\n');

export const ACTION_NAMES = [
  'goto', 'click', 'fill', 'press', 'select', 'check', 'uncheck', 'expect_visible', 'expect_text', 'expect_url', 'done',
] as const;

export interface PromptInput {
  test: TestV1;
  kind: 'step' | 'expectation';
  item: string;
  done: string[];
  error?: string;
  /** Data the item refers to. A value is absent when its key is secret. */
  data?: { token: string; value?: string }[];
  snapshot: Snapshot;
}

export function buildPrompt(i: PromptInput): string {
  const els = i.snapshot.elements
    .map((e) => `- ${e.role} "${e.name}" [ref=${e.ref}]${e.value ? ` value="${e.value}"` : ''}`)
    .join('\n');
  return [
    `Test: ${i.test.title}`,
    `Current ${i.kind}: ${i.item}`,
    ...(i.data?.length
      ? ['Test data. Where an action needs one of these, write the token itself:', ...i.data.map((d) => `${d.token} = ${d.value ?? '(hidden)'}`)]
      : []),
    `Actions already done for this ${i.kind}: ${i.done.length ? i.done.join('; ') : 'none'}`,
    ...(i.error ? [`The last action failed: ${i.error}`] : []),
    `Page: ${i.snapshot.url} (${i.snapshot.title})`,
    'Snapshot:',
    els || '(empty page)',
  ].join('\n');
}

/** Extracts the first JSON object from a reply, tolerating code fences and chatter. */
export function parseAction(text: string): Action {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('The model reply had no action.');
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new Error('The model reply was not valid JSON.');
  }
  const a = raw as Record<string, unknown>;
  if (typeof a.action !== 'string' || !(ACTION_NAMES as readonly string[]).includes(a.action)) {
    throw new Error('The model reply named an unknown action.');
  }
  const need = (k: string) => {
    if (typeof a[k] !== 'string' || a[k] === '') throw new Error(`The model reply for ${a.action} lacked "${k}".`);
  };
  switch (a.action) {
    case 'goto': need('path'); break;
    case 'fill': case 'select': need('ref'); need('value'); break;
    case 'press': need('ref'); need('key'); break;
    case 'expect_text': need('ref'); need('text'); break;
    case 'expect_url': need('contains'); break;
    case 'done': break;
    default: need('ref');
  }
  return a as unknown as Action;
}
