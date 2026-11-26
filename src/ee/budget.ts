/**
 * Ported from KaaS-team/factory@c04906f797376179be9081930d33e04ab6535f99 ee/contract/budget.go, ee/contract/reference_test.go
 * Original licence: Apache-2.0. The period reset is new: a limit with a period starts a fresh spend count at 00:00 UTC.
 */
import { ContractError, REASON, type BudgetKey, type BudgetLimit, type Micros, type Period, type Reservation } from './contract.ts';

export const microsOf = (usd: number): Micros => Math.round(usd * 1e6);

const keyOf = (k: BudgetKey) => `${k.scope}/${k.id}`;

/** Start of the window containing `t`, in UTC. A week starts on Monday. */
export function periodStart(period: Period, t: Date): number {
  const d = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()));
  if (period === 'week') d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  if (period === 'month') d.setUTCDate(1);
  return d.getTime();
}

interface Limit { micros: Micros; period?: Period }

/** Holds and spends money against limits. A key with no limit is unlimited. */
export class Budget {
  private readonly limits = new Map<string, Limit>();
  private readonly spent = new Map<string, { micros: Micros; window: number }>();
  private readonly open = new Map<string, Reservation>();
  private next = 0;
  private readonly now: () => Date;

  private readonly onCommit?: (snapshot: Record<string, { micros: Micros; window: number }>) => void;

  constructor(limits: Iterable<{ key: BudgetKey; micros: Micros; period?: Period }>, now: () => Date = () => new Date(), onCommit?: (snapshot: Record<string, { micros: Micros; window: number }>) => void) {
    this.now = now;
    this.onCommit = onCommit;
    for (const l of limits) this.limits.set(keyOf(l.key), { micros: l.micros, period: l.period });
  }

  /** From a policy's effective limits. */
  static fromPolicy(limits: BudgetLimit[], now?: () => Date, onCommit?: Budget['onCommit']): Budget {
    return new Budget(limits.map((l) => ({ key: { scope: l.scope, id: l.id }, micros: microsOf(l.usd), period: l.period })), now, onCommit);
  }

  /** Spend so far, for saving between runs. Open reservations are not part of it. */
  snapshot(): Record<string, { micros: Micros; window: number }> {
    return Object.fromEntries(this.spent);
  }

  restore(s: Record<string, { micros: Micros; window: number }>): void {
    for (const [k, v] of Object.entries(s)) this.spent.set(k, { micros: v.micros, window: v.window });
  }

  private spentOf(id: string): Micros {
    const s = this.spent.get(id);
    if (!s) return 0;
    const p = this.limits.get(id)?.period;
    if (p && s.window !== periodStart(p, this.now())) return 0;
    return s.micros;
  }

  private remainingOf(k: BudgetKey): Micros | undefined {
    const id = keyOf(k);
    const l = this.limits.get(id);
    if (!l) return undefined;
    let left = l.micros - this.spentOf(id);
    for (const r of this.open.values()) if (r.keys.some((x) => keyOf(x) === id)) left -= r.amount;
    return left;
  }

  /** Holds amount against every key at once, or holds nothing and throws ErrBudgetExceeded naming the key. */
  reserve(keys: BudgetKey[], amount: Micros): Reservation {
    if (!(amount > 0)) throw new Error('amount must be > 0');
    for (const k of keys) {
      const left = this.remainingOf(k);
      if (left !== undefined && amount > left) throw new ContractError(REASON.budgetExceeded, `${k.scope}/${k.id}`);
    }
    const r: Reservation = { id: String(++this.next), keys: keys.map((k) => ({ ...k })), amount };
    this.open.set(r.id, r);
    return r;
  }

  private close(id: string): Reservation {
    const r = this.open.get(id);
    if (!r) throw new ContractError(REASON.budgetUnknownReservation, JSON.stringify(id));
    this.open.delete(id);
    return r;
  }

  /** Records actual as spent, even past the limit, and closes the reservation. */
  commit(id: string, actual: Micros): void {
    const r = this.close(id);
    for (const k of r.keys) {
      const kid = keyOf(k);
      const p = this.limits.get(kid)?.period;
      this.spent.set(kid, { micros: this.spentOf(kid) + actual, window: p ? periodStart(p, this.now()) : 0 });
    }
    this.onCommit?.(this.snapshot());
  }

  release(id: string): void {
    this.close(id);
  }

  remaining(k: BudgetKey): { remaining: Micros; ok: boolean } {
    const left = this.remainingOf(k);
    return left === undefined ? { remaining: 0, ok: false } : { remaining: left, ok: true };
  }
}
