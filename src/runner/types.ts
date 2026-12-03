/** Shared shapes for the runner: snapshots, actions and recordings. */
import type { RedactRules } from '../redact/index.ts';

/** How a spec finds an element. Ordered by stability when a driver picks one. */
export type Locator =
  | { kind: 'label'; text: string }
  | { kind: 'role'; role: string; name?: string }
  | { kind: 'testid'; id: string }
  | { kind: 'placeholder'; text: string }
  | { kind: 'text'; text: string };

export interface SnapshotElement {
  ref: string;
  role: string;
  name: string;
  /** Current value for inputs, never a password. */
  value?: string;
}

export interface Snapshot {
  url: string;
  title: string;
  elements: SnapshotElement[];
}

export type Action =
  | { action: 'goto'; path: string }
  | { action: 'click'; ref: string }
  | { action: 'fill'; ref: string; value: string }
  | { action: 'press'; ref: string; key: string }
  | { action: 'select'; ref: string; value: string }
  | { action: 'check'; ref: string }
  | { action: 'uncheck'; ref: string }
  | { action: 'expect_visible'; ref: string }
  | { action: 'expect_text'; ref: string; text: string }
  | { action: 'expect_url'; contains: string }
  | { action: 'done' };

/** An action as recorded: refs are replaced by the stable locator the driver chose. */
export type RecordedAction =
  | { action: 'goto'; path: string }
  | { action: 'click' | 'check' | 'uncheck' | 'expect_visible'; locator: Locator }
  | { action: 'fill' | 'select'; locator: Locator; value: string }
  | { action: 'press'; locator: Locator; key: string }
  | { action: 'expect_text'; locator: Locator; text: string }
  | { action: 'expect_url'; contains: string };

/** Thrown by `Driver.replay` when a recorded locator matches nothing, or more than one element. Healing starts here. */
export class LocatorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LocatorError';
  }
}

/** What a driver captures at the end of a step. Masking is already applied to the screenshot and the DOM. */
export interface Capture {
  screenshot: Uint8Array;
  dom: string;
  /** Current values and text of the masked elements, so the runner can scrub them from everything else it writes. */
  masked: string[];
}

/** What the runner needs from a browser. The Playwright driver implements it; tests use a fake. */
export interface Driver {
  snapshot(): Promise<Snapshot>;
  /** Performs one action and returns its recorded form. Throws a short message on failure. */
  perform(action: Exclude<Action, { action: 'done' }>): Promise<RecordedAction>;
  /** Replays a recorded action by its stable locator. Throws LocatorError when the locator no longer matches. */
  replay?(action: RecordedAction): Promise<void>;
  /** Screenshot and DOM of the page with the masked elements hidden. */
  capture?(rules: RedactRules): Promise<Capture>;
  close(): Promise<void>;
}

/** Told when each step starts and ends, so evidence can be captured per step. */
export interface StepObserver {
  start(text: string): void;
  end(driver: Driver, ok: boolean): Promise<void>;
}

export interface RecordedStep {
  text: string;
  kind: 'step' | 'expectation';
  actions: RecordedAction[];
}

export interface Recording {
  test_id: string;
  source: string;
  title: string;
  steps: RecordedStep[];
}
