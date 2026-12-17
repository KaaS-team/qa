/** Spend ledger for model calls: `.kaas-qa/spend.jsonl`, one JSON line per call. Owned by A01. */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface Price {
  /** US dollars per million input tokens. */
  inputPerMTok: number;
  /** US dollars per million output tokens. */
  outputPerMTok: number;
}

export type PriceTable = Record<string, Price>;

export interface SpendEntry {
  at: string;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export const SPEND_FILE = join('.kaas-qa', 'spend.jsonl');

export function costOf(price: Price, inputTokens: number, outputTokens: number): number {
  return (inputTokens * price.inputPerMTok + outputTokens * price.outputPerMTok) / 1e6;
}

export class SpendLedger {
  readonly path: string;
  constructor(configDir: string) {
    this.path = join(configDir, SPEND_FILE);
  }

  entries(): SpendEntry[] {
    if (!existsSync(this.path)) return [];
    return readFileSync(this.path, 'utf8')
      .split('\n')
      .filter((l) => l.trim())
      .flatMap((l) => {
        try {
          return [JSON.parse(l) as SpendEntry];
        } catch {
          return [];
        }
      });
  }

  spentUsd(provider: string): number {
    return this.entries().filter((e) => e.provider === provider).reduce((sum, e) => sum + e.costUsd, 0);
  }

  /** Throws a plain error when the provider has already reached its cap. Call before any request. */
  assertUnderCap(provider: string, budgetUsd: number | undefined): void {
    if (budgetUsd === undefined) return;
    const spent = this.spentUsd(provider);
    if (spent >= budgetUsd) {
      throw new Error(
        `The spend cap for ${provider} is reached ($${spent.toFixed(4)} of $${budgetUsd.toFixed(2)}). No model call was made. Raise "budgetUsd" in the model config or clear ${SPEND_FILE}.`,
      );
    }
  }

  record(entry: Omit<SpendEntry, 'at'>): void {
    mkdirSync(dirname(this.path), { recursive: true });
    appendFileSync(this.path, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
  }
}
