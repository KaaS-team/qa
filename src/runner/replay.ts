/** Replays a stored recording by its stable locators, with no model calls. A locator that no longer matches is healed, then retried. */
import { parseEmailLinkStep } from '../auth-data/index.ts';
import { healLocator, type HealPatch } from '../heal/index.ts';
import { fillAction, type CaseResult, type TestData } from './agent.ts';
import type { ModelClient } from './model.ts';
import { actionCode, compileSpec, locatorExpr, parseLocatorCode } from './spec.ts';
import { LocatorError, type Driver, type EmailLinkAction, type PageAction, type RecordedAction, type RecordedStep, type Recording, type Snapshot, type StepObserver } from './types.ts';

export interface ReplayOptions {
  /** Answers heal prompts. */
  model: ModelClient;
  /** Repo-relative path of the compiled spec the heal patch applies to. */
  specPath: string;
  /** Scrubs anything sent to the model. */
  mask?: (text: string) => string;
  observer?: StepObserver;
  /** For the data references a recording holds. */
  data?: TestData;
  /** Performs a recorded email step against the inbox. */
  email?: (action: EmailLinkAction) => Promise<void>;
  /** Renders the spec the heal patch applies to. Defaults to the plain compiler. */
  render?: { spec(recording: Recording): string; line(action: PageAction): string };
}

export interface ReplayResult extends CaseResult {
  heals: HealPatch[];
}

export function snapshotText(s: Snapshot): string {
  const els = s.elements.map((e) => `- ${e.role} "${e.name}"${e.value ? ` value="${e.value}"` : ''}`).join('\n');
  return [`Page: ${s.url} (${s.title})`, els || '(empty page)'].join('\n');
}

type Replayable = Driver & Required<Pick<Driver, 'replay'>>;

/** Replays one action under the same data rules as the first run: a recording is a file anyone can edit. */
async function replayAction(driver: Replayable, action: PageAction, step: RecordedStep, data?: TestData): Promise<void> {
  const filled = fillAction(action, step, data);
  await driver.replay(filled.action, filled.secretOrigin);
}

export function canReplay(driver: Driver): driver is Replayable {
  return typeof driver.replay === 'function';
}

export async function replayRecording(stored: Recording, driver: Replayable, o: ReplayOptions): Promise<ReplayResult> {
  const recording = structuredClone(stored);
  const heals: HealPatch[] = [];
  const mask = o.mask ?? ((t: string) => t);
  for (const step of recording.steps) {
    o.observer?.start(step.text);
    let why: string | undefined;
    try {
      for (let i = 0; i < step.actions.length; i++) {
        const action = step.actions[i] as RecordedAction;
        if (action.action === 'email_link') {
          const named = parseEmailLinkStep(step.text);
          if (named?.to !== action.to || named.link !== action.link) throw new Error('The recorded email step does not match its step.');
          if (!o.email) throw new Error('No email inbox is available to this run.');
          await o.email(action);
          continue;
        }
        try {
          await replayAction(driver, action, step, o.data);
        } catch (e) {
          if (!(e instanceof LocatorError) || !('locator' in action)) throw e;
          const healed = await heal(recording, step.text, action, driver, o, mask);
          heals.push(healed.patch);
          step.actions[i] = healed.action;
          await replayAction(driver, healed.action, step, o.data);
        }
      }
    } catch (e) {
      why = (e as Error).message;
    } finally {
      await o.observer?.end(driver, why === undefined);
    }
    if (why !== undefined) return { status: 'failed', recording, heals, message: `Could not complete "${step.text}": ${why}` };
  }
  return { status: 'passed', recording, heals };
}

async function heal(
  recording: Recording,
  stepText: string,
  action: Extract<PageAction, { locator: unknown }>,
  driver: Driver,
  o: ReplayOptions,
  mask: (text: string) => string,
): Promise<{ action: PageAction; patch: HealPatch }> {
  const brokenLocator = locatorExpr(action.locator);
  const render = o.render ?? { spec: compileSpec, line: actionCode };
  const spec = render.spec(recording);
  // healLocator needs the broken locator exactly once. A spec that uses it twice gets a patch for the failing line.
  const specSource = spec.split(brokenLocator).length === 2 ? spec : render.line(action);
  let patch: HealPatch;
  try {
    patch = await healLocator(o.model, {
      specPath: o.specPath,
      specSource,
      step: mask(stepText),
      brokenLocator,
      snapshot: mask(snapshotText(await driver.snapshot())),
    });
  } catch (e) {
    throw new Error(`The locator ${brokenLocator} no longer matches, and healing it failed: ${(e as Error).message}`);
  }
  const locator = parseLocatorCode(patch.newLocator);
  if (!locator) throw new Error(`The locator ${brokenLocator} no longer matches, and the healed locator could not be read.`);
  return { action: { ...action, locator } as PageAction, patch };
}
