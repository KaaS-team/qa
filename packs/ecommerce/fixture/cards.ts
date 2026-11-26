/** Stripe test card numbers and what the fixture does with them. */
export type CardOutcome = 'succeeds' | 'declined' | 'insufficient_funds' | 'expired_card' | 'requires_3ds' | 'fails_3ds';

export const TEST_CARDS: Record<string, CardOutcome> = {
  '4242424242424242': 'succeeds',
  '4000000000000002': 'declined',
  '4000000000009995': 'insufficient_funds',
  '4000000000000069': 'expired_card',
  '4000002500003155': 'requires_3ds',
  '4000008400001629': 'fails_3ds',
};

/** Whether MM/YY is in the past on the given UTC date (YYYY-MM-DD). The card is good through the end of its month. */
export function isExpired(exp: string, today: string): boolean {
  const m = /^(\d{2})\/(\d{2})$/.exec(exp);
  if (!m) return true;
  const month = Number(m[1]);
  const year = 2000 + Number(m[2]);
  if (month < 1 || month > 12) return true;
  return `${year}-${String(month).padStart(2, '0')}` < today.slice(0, 7);
}
