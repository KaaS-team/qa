/** Replays a stored recording by its stable locators, with no model calls. A locator that no longer matches is healed, then retried. */
import { healLocator, type HealPatch } from '../heal/index.ts';
import type { CaseResult } from './agent.ts';
import type { ModelClient } from './model.ts';
import { actionCode, compileSpec, locatorExpr, parseLocatorCode } from './spec.ts';
import { LocatorError, type Driver, type RecordedAction, type Recording, type Snapshot, type StepObserver } from './types.ts';

export interface ReplayOptions {
  /** Answers heal prompts. */
  model: ModelClient;
  /** Repo-relative path of the compiled spec the heal patch applies to. */
  specPath: string;
  /** Scrubs anything sent to the model. */
  mask?: (text: string) => string;
  observer?: StepObserver;
}

export interface ReplayResult extends CaseResult {
  heals: HealPatch[];
}

export function snapshotText(s: Snapshot): string {
  const els = s.elements.map((e) => `- ${e.role} "${e.name}"${e.value ? ` value="${e.value}"` : ''}`).join('\n');
  return [`Page: ${s.url} (${s.title})`, els || '(empty page)'].join('\n');
}

type Replayable = Driver & { replay(action: RecordedAction): Promise<void> };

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
        try {
          await driver.replay(action);
        } catch (e) {
          if (!(e instanceof LocatorError) || !('locator' in action)) throw e;
          const healed = await heal(recording, step.text, action, driver, o.model, o.specPath, mask);
          heals.push(healed.patch);
          step.actions[i] = healed.action;
          await driver.replay(healed.action);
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
  action: Extract<RecordedAction, { locator: unknown }>,
  driver: Driver,
  model: ModelClient,
  specPath: string,
  mask: (text: string) => string,
): Promise<{ action: RecordedAction; patch: HealPatch }> {
  const brokenLocator = locatorExpr(action.locator);
  const spec = compileSpec(recording);
  // healLocator needs the broken locator exactly once. A spec that uses it twice gets a patch for the failing line.
  const specSource = spec.split(brokenLocator).length === 2 ? spec : actionCode(action);
  let patch: HealPatch;
  try {
    patch = await healLocator(model, {
      specPath,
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
  return { action: { ...action, locator } as RecordedAction, patch };
}
