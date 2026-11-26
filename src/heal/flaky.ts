/**
 * Flaky quarantine. A test that fails, then passes on retry, has flipped. After `flipThreshold` flips it is
 * quarantined: it still runs, but a failure does not block. It leaves quarantine after `cleanRunsToRelease`
 * runs in a row that pass on the first try. A hard failure while quarantined restarts that count.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

export type Outcome = 'pass' | 'flip' | 'fail';

export interface LedgerEntry {
  flips: number;
  quarantined: boolean;
  clean_streak: number;
  /** ISO 8601 timestamp of the run that quarantined the test. */
  quarantined_at?: string;
  last_flip_at?: string;
}

export interface Ledger {
  flip_threshold: number;
  clean_runs_to_release: number;
  tests: Record<string, LedgerEntry>;
}

export function newLedger(flipThreshold = 3, cleanRunsToRelease = 10): Ledger {
  return { flip_threshold: flipThreshold, clean_runs_to_release: cleanRunsToRelease, tests: {} };
}

export function recordOutcome(ledger: Ledger, testId: string, outcome: Outcome, at: string): Ledger {
  const prev = ledger.tests[testId] ?? { flips: 0, quarantined: false, clean_streak: 0 };
  const e: LedgerEntry = { ...prev };
  if (outcome === 'flip') {
    e.flips += 1;
    e.clean_streak = 0;
    e.last_flip_at = at;
    if (!e.quarantined && e.flips >= ledger.flip_threshold) {
      e.quarantined = true;
      e.quarantined_at = at;
    }
  } else if (outcome === 'fail') {
    e.clean_streak = 0;
  } else if (e.quarantined) {
    e.clean_streak += 1;
    if (e.clean_streak >= ledger.clean_runs_to_release) {
      return { ...ledger, tests: { ...ledger.tests, [testId]: { flips: 0, quarantined: false, clean_streak: 0 } } };
    }
  }
  return { ...ledger, tests: { ...ledger.tests, [testId]: e } };
}

export function isQuarantined(ledger: Ledger, testId: string): boolean {
  return ledger.tests[testId]?.quarantined === true;
}

/** True when a failure of this test should fail the run. */
export function blocksRun(ledger: Ledger, testId: string, outcome: Outcome): boolean {
  return outcome === 'fail' && !isQuarantined(ledger, testId);
}

export function loadLedger(path: string): Ledger {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Ledger) : newLedger();
}

export function saveLedger(path: string, ledger: Ledger): void {
  writeFileSync(path, `${JSON.stringify(ledger, null, 2)}\n`);
}
