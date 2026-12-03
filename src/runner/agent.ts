/** The loop: for each step and expectation, show the model a snapshot and perform what it picks. */
import type { TestV1 } from '../contracts/index.ts';
import type { ModelClient } from './model.ts';
import { SYSTEM, buildPrompt, parseAction } from './prompt.ts';
import type { Action, Driver, RecordedStep, Recording, StepObserver } from './types.ts';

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
}

const describe = (a: Action): string => {
  const { action, ...rest } = a as Action & Record<string, unknown>;
  return `${action}${Object.keys(rest).length ? ' ' + JSON.stringify(rest) : ''}`;
};

export async function runTest(test: TestV1, driver: Driver, model: ModelClient, hooks: RunHooks = {}): Promise<CaseResult> {
  const recording: Recording = { test_id: test.id, source: test.source, title: test.title, steps: [] };
  const mask = hooks.mask ?? ((t: string) => t);
  const items = [
    ...test.steps.map((s) => ({ text: s.text, kind: 'step' as const })),
    ...test.expectations.map((text) => ({ text, kind: 'expectation' as const })),
  ];
  for (const item of items) {
    const step: RecordedStep = { text: item.text, kind: item.kind, actions: [] };
    recording.steps.push(step);
    hooks.observer?.start(item.text);
    let why: string | undefined;
    try {
      why = await runItem(test, item, step, driver, model, mask);
    } finally {
      await hooks.observer?.end(driver, why === undefined);
    }
    if (why !== undefined) return fail(recording, item.text, why);
  }
  return { status: 'passed', recording };
}

/** Runs one step or expectation. Returns undefined when it finished, else why it did not. */
async function runItem(
  test: TestV1,
  item: { text: string; kind: 'step' | 'expectation' },
  step: RecordedStep,
  driver: Driver,
  model: ModelClient,
  mask: (text: string) => string,
): Promise<string | undefined> {
  const done: string[] = [];
  let error: string | undefined;
  let failures = 0;
  for (let n = 0; n < MAX_ACTIONS_PER_ITEM; n++) {
    let action: Action;
    try {
      const prompt = mask(buildPrompt({ test, kind: item.kind, item: item.text, done, error, snapshot: await driver.snapshot() }));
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
      step.actions.push(await driver.perform(action));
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
