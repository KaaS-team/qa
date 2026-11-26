/**
 * Price a cart. Order of operations, always:
 * 1. promo code (percent off goods), 2. voucher (fixed amount off what is left),
 * 3. shipping, 4. tax, 5. gift card (applied last, after tax and shipping).
 * All amounts are integer cents.
 */
import { HttpError } from '../../server.ts';

export const PRODUCTS: Record<string, { name: string; price: number }> = {
  TSHIRT: { name: 'T-shirt', price: 2500 },
  MUG: { name: 'Mug', price: 1200 },
  HOODIE: { name: 'Hoodie', price: 6000 },
};

interface Promo {
  percent: number;
  /** Subtotal in cents the cart needs before the code works. */
  min?: number;
  /** Last day the code works, as a UTC date. */
  until?: string;
}
export const PROMOS: Record<string, Promo> = {
  SAVE10: { percent: 10 },
  BIGSPEND15: { percent: 15, min: 10000 },
  EXPIRED20: { percent: 20, until: '2020-12-31' },
};
export const VOUCHERS: Record<string, number> = { VOUCHER5: 500, VOUCHER50: 5000 };

export interface Region {
  taxBps: number;
  shipping: number;
  freeShippingOver: number;
  /** True when shipping is taxed too, as VAT regions do. */
  taxShipping: boolean;
}
export const REGIONS: Record<string, Region> = {
  'US-CA': { taxBps: 725, shipping: 500, freeShippingOver: 10000, taxShipping: false },
  DE: { taxBps: 1900, shipping: 800, freeShippingOver: 15000, taxShipping: true },
  GB: { taxBps: 2000, shipping: 700, freeShippingOver: 12000, taxShipping: true },
};

export interface PriceInput {
  items: { sku: string; qty: number }[];
  region: string;
  promo?: string;
  voucher?: string;
  giftCardBalance?: number;
  today: string;
}
export interface Price {
  subtotal: number;
  promoDiscount: number;
  voucherDiscount: number;
  shipping: number;
  tax: number;
  total: number;
  giftCardApplied: number;
  due: number;
}

export function checkPromo(code: string, subtotal: number, today: string): Promo {
  const promo = PROMOS[code];
  if (!promo) throw new HttpError(422, 'promo_unknown');
  if (promo.until && today > promo.until) throw new HttpError(422, 'promo_expired');
  if (promo.min && subtotal < promo.min) throw new HttpError(422, 'promo_minimum_not_met');
  return promo;
}

export function price(input: PriceInput): Price {
  const region = REGIONS[input.region];
  if (!region) throw new HttpError(422, 'region_unsupported');
  const subtotal = input.items.reduce((sum, i) => sum + (PRODUCTS[i.sku]?.price ?? 0) * i.qty, 0);
  const promoDiscount = input.promo ? Math.round((subtotal * checkPromo(input.promo, subtotal, input.today).percent) / 100) : 0;
  const afterPromo = subtotal - promoDiscount;
  const voucherValue = input.voucher ? VOUCHERS[input.voucher] : 0;
  if (voucherValue === undefined) throw new HttpError(422, 'voucher_unknown');
  const voucherDiscount = Math.min(voucherValue, afterPromo);
  const goods = afterPromo - voucherDiscount;
  const shipping = subtotal === 0 || afterPromo >= region.freeShippingOver ? 0 : region.shipping;
  const taxable = goods + (region.taxShipping ? shipping : 0);
  const tax = Math.round((taxable * region.taxBps) / 10000);
  const total = goods + shipping + tax;
  const giftCardApplied = Math.min(input.giftCardBalance ?? 0, total);
  return { subtotal, promoDiscount, voucherDiscount, shipping, tax, total, giftCardApplied, due: total - giftCardApplied };
}
