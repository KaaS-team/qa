/** The loop: for each step and expectation, show the model a snapshot and perform what it picks. */
import { fillData, namedRefs, parseEmailLinkStep, REFERENCE_FIELDS, typesSecret, type ParsedEmailStep } from '../auth-data/index.ts';
import type { TestV1 } from '../contracts/index.ts';
import type { ModelClient } from './model.ts';
import { SYSTEM, buildPrompt, parseAction } from './prompt.ts';
import type { Action, Driver, EmailLinkAction, RecordedStep, Recording, StepObserver } from './types.ts';

export const MAX_ACTIONS_PER_ITEM = 8;
export const MAX_FAILURES_PER_ITEM = 2;

export interface CaseResult {
  status: 'passed' | 'failed';
  recording: Recording;
  /** Plain-English reason, safe to show customers. */
  message?: string;
}

export interface RunHooks {
  /** Scrubs a prompt before it is sent to the model. */
  mask?: (text: string) => string;
  /** Told when each step starts and ends, for per-step evidence. */
  observer?: StepObserver;
  data?: TestData;
  /** Performs an email step against the inbox. Without it, an email step fails. */
  email?: (action: EmailLinkAction) => Promise<void>;
}

/** A test's data, and the app its secrets belong to. */
export interface TestData {
  /** Values keyed `set.key`. */
  values: Record<string, string>;
  /** Keys of `values` that are never shown to the model, and only typed on the app under test. */
  secrets: ReadonlySet<string>;
  /** The base URL the run was given. */
  baseUrl: string;
}

/**
 * The action with the data references of this step replaced by their values. `secretOrigin` is set when it types a
 * secret: the driver must perform it only on a page of that origin. Throws when the step may not read what it asks for.
 */
export function fillAction<T extends object>(action: T, step: { text: string; data_ref?: string }, data?: TestData): { action: T; secretOrigin?: string } {
  const typed = typesSecret(action, namedRefs(step), data?.secrets ?? new Set());
  const out = { ...action } as Record<string, unknown>;
  for (const k of REFERENCE_FIELDS) if (typeof out[k] === 'string') out[k] = fillData(out[k] as string, data?.values ?? {});
  return { action: out as T, ...(typed && data ? { secretOrigin: new URL(data.baseUrl).origin } : {}) };
}

/** The recorded form keeps the references the model wrote, never the values they stood for. */
function keepReferences<T extends object>(recorded: T, written: object): T {
  const out = { ...recorded } as Record<string, unknown>;
  const from = written as Record<string, unknown>;
  for (const k of REFERENCE_FIELDS) if (typeof from[k] === 'string' && typeof out[k] === 'string') out[k] = from[k];
  return out as T;
}

interface Item {
  text: string;
  kind: 'step' | 'expectation';
  data_ref?: string;
}

const describe = (a: Action): string => {
  const { action, ...rest } = a as Action & Record<string, unknown>;
  return `${action}${Object.keys(rest).length ? ' ' + JSON.stringify(rest) : ''}`;
};

export async function runTest(test: TestV1, driver: Driver, model: ModelClient, hooks: RunHooks = {}): Promise<CaseResult> {
  const recording: Recording = { test_id: test.id, source: test.source, title: test.title, steps: [] };
  const mask = hooks.mask ?? ((t: string) => t);
  const items: Item[] = [
    ...test.steps.map((s) => ({ text: s.text, kind: 'step' as const, ...(s.data_ref ? { data_ref: s.data_ref } : {}) })),
    ...test.expectations.map((text) => ({ text, kind: 'expectation' as const })),
  ];
  for (const item of items) {
    const step: RecordedStep = { text: item.text, kind: item.kind, ...(item.data_ref ? { data_ref: item.data_ref } : {}), actions: [] };
    recording.steps.push(step);
    hooks.observer?.start(item.text);
    let why: string | undefined;
    try {
      const email = item.kind === 'step' ? parseEmailLinkStep(item.text) : undefined;
      why = email ? await runEmail(email, step, hooks) : await runItem(test, item, step, driver, model, mask, hooks);
    } finally {
      await hooks.observer?.end(driver, why === undefined);
    }
    if (why !== undefined) return fail(recording, item.text, why);
  }
  return { status: 'passed', recording };
}

/** The email step takes no model call: the inbox is read and the link opened. */
async function runEmail(parsed: ParsedEmailStep, step: RecordedStep, hooks: RunHooks): Promise<string | undefined> {
  const action: EmailLinkAction = { action: 'email_link', to: parsed.to, link: parsed.link };
  if (!hooks.email) return 'No email inbox is available to this run.';
  try {
    await hooks.email(action);
  } catch (e) {
    return (e as Error).message;
  }
  step.actions.push(action);
  return undefined;
}

/** Runs one step or expectation. Returns undefined when it finished, else why it did not. */
async function runItem(
  test: TestV1,
  item: Item,
  step: RecordedStep,
  driver: Driver,
  model: ModelClient,
  mask: (text: string) => string,
  hooks: RunHooks,
): Promise<string | undefined> {
  const data = [...namedRefs(item)]
    .filter((r) => hooks.data?.values[r] !== undefined)
    .map((r) => ({ token: `{{data.${r}}}`, ...(hooks.data?.secrets.has(r) ? {} : { value: hooks.data?.values[r] }) }));
  const done: string[] = [];
  let error: string | undefined;
  let failures = 0;
  for (let n = 0; n < MAX_ACTIONS_PER_ITEM; n++) {
    let action: Action;
    try {
      const prompt = mask(buildPrompt({ test, kind: item.kind, item: item.text, done, error, data, snapshot: await driver.snapshot() }));
      action = parseAction((await model.complete({ system: SYSTEM, prompt })).text);
    } catch (e) {
      return (e as Error).message;
    }
    if (action.action === 'done') {
      if (item.kind === 'expectation' && !step.actions.some((a) => a.action.startsWith('expect_'))) {
        error = 'An expectation needs an expect_ action before done.';
        if (++failures > MAX_FAILURES_PER_ITEM) break;
        continue;
      }
      return undefined;
    }
    try {
      const filled = fillAction(action, item, hooks.data);
      step.actions.push(keepReferences(await driver.perform(filled.action, filled.secretOrigin), action));
      done.push(describe(action));
      error = undefined;
    } catch (e) {
      error = (e as Error).message;
      if (++failures > MAX_FAILURES_PER_ITEM) break;
    }
  }
  return error ?? 'The step took too many actions.';
}

function fail(recording: Recording, item: string, why: string): CaseResult {
  return { status: 'failed', recording, message: `Could not complete "${item}": ${why}` };
}
