/** Fixture shop for the ecommerce pack. In memory, deterministic, no network. */
import { HttpError, listen, makeHandler, num, str, type Routes, type RunningFixture } from '../../server.ts';
import { TEST_CARDS, isExpired } from './cards.ts';
import { PRODUCTS, price, type Price } from './pricing.ts';

interface Cart {
  id: string;
  items: { sku: string; qty: number }[];
  promo?: string;
  voucher?: string;
  email?: string;
  lastActivity: number;
  done: boolean;
  reminded: boolean;
}
interface Order {
  id: string;
  cartId: string;
  status: 'paid' | 'pending_3ds' | 'failed';
  price: Price;
  giftCard?: string;
  cardOutcome?: string;
}

export interface ShopOptions {
  /** Start of the fixture clock in ms. Defaults to a fixed date so tests do not drift. */
  start?: number;
}

export function createShopRoutes(opts: ShopOptions = {}): Routes {
  let clock = opts.start ?? Date.parse('2026-11-26T09:00:00Z');
  const carts = new Map<string, Cart>();
  const orders = new Map<string, Order>();
  const giftCards = new Map<string, number>([
    ['GIFT-25', 2500],
    ['GIFT-BIG', 50000],
    ['GIFT-EMPTY', 0],
  ]);
  const usedVouchers = new Set<string>();
  const outbox: { to: string; subject: string; link: string }[] = [];
  const today = () => new Date(clock).toISOString().slice(0, 10);

  const cartOf = (id: string): Cart => {
    const cart = carts.get(id);
    if (!cart) throw new HttpError(404, 'cart_not_found');
    return cart;
  };
  const view = (cart: Cart, region = 'US-CA', giftCard?: string) => ({
    id: cart.id,
    items: cart.items,
    promo: cart.promo ?? null,
    voucher: cart.voucher ?? null,
    price: quote(cart, region, giftCard),
  });
  const quote = (cart: Cart, region: string, giftCard?: string): Price => {
    const balance = giftCard === undefined ? 0 : giftCards.get(giftCard);
    if (balance === undefined) throw new HttpError(422, 'gift_card_unknown');
    if (giftCard !== undefined && balance === 0) throw new HttpError(422, 'gift_card_empty');
    const input = { items: cart.items, region, today: today(), giftCardBalance: balance ?? 0 };
    return price({ ...input, ...(cart.promo ? { promo: cart.promo } : {}), ...(cart.voucher ? { voucher: cart.voucher } : {}) });
  };
  const settle = (cart: Cart, order: Order) => {
    order.status = 'paid';
    cart.done = true;
    if (cart.voucher) usedVouchers.add(cart.voucher);
    if (order.giftCard) giftCards.set(order.giftCard, (giftCards.get(order.giftCard) ?? 0) - order.price.giftCardApplied);
  };

  return {
    'POST /api/carts': ({ body }) => {
      const cart: Cart = { id: `cart-${carts.size + 1}`, items: [], lastActivity: clock, done: false, reminded: false };
      if (str(body.email)) cart.email = str(body.email);
      carts.set(cart.id, cart);
      return { status: 201, json: view(cart) };
    },
    'GET /api/carts/:id': ({ params, query }) => json(view(cartOf(params.id ?? ''), query.get('region') ?? 'US-CA')),
    'POST /api/carts/:id/items': ({ params, body }) => {
      const cart = cartOf(params.id ?? '');
      const sku = str(body.sku);
      const qty = num(body.qty, 1);
      if (!PRODUCTS[sku]) throw new HttpError(422, 'sku_unknown');
      if (!Number.isInteger(qty) || qty < 1) throw new HttpError(422, 'qty_invalid');
      const line = cart.items.find((i) => i.sku === sku);
      if (line) line.qty += qty;
      else cart.items.push({ sku, qty });
      cart.lastActivity = clock;
      return json(view(cart));
    },
    'POST /api/carts/:id/promo': ({ params, body }) => {
      const cart = cartOf(params.id ?? '');
      const code = str(body.code).toUpperCase();
      // Throws when the code is unknown, expired or under its minimum.
      price({ items: cart.items, region: 'US-CA', promo: code, today: today() });
      cart.promo = code;
      cart.lastActivity = clock;
      return json(view(cart));
    },
    'POST /api/carts/:id/voucher': ({ params, body }) => {
      const cart = cartOf(params.id ?? '');
      const code = str(body.code).toUpperCase();
      if (usedVouchers.has(code)) throw new HttpError(422, 'voucher_used');
      price({ items: cart.items, region: 'US-CA', voucher: code, today: today() });
      cart.voucher = code;
      cart.lastActivity = clock;
      return json(view(cart));
    },
    'POST /api/carts/:id/checkout': ({ params, body }) => {
      const cart = cartOf(params.id ?? '');
      if (cart.done) throw new HttpError(409, 'cart_already_paid');
      if (cart.items.length === 0) throw new HttpError(422, 'cart_empty');
      const giftCard = str(body.giftCard).toUpperCase() || undefined;
      const p = quote(cart, str(body.region) || 'US-CA', giftCard);
      const newOrder = (): Order => {
        const order: Order = { id: `order-${orders.size + 1}`, cartId: cart.id, status: 'pending_3ds', price: p, ...(giftCard ? { giftCard } : {}) };
        orders.set(order.id, order);
        return order;
      };
      if (p.due === 0) {
        const order = newOrder();
        settle(cart, order);
        return json({ status: 'paid', orderId: order.id, price: p });
      }
      // Check the card before any order exists, so a refused card leaves no order behind.
      const card = (body.card ?? {}) as { number?: string; exp?: string };
      const outcome = TEST_CARDS[card.number ?? ''];
      if (!outcome) throw new HttpError(402, 'card_declined');
      if (isExpired(str(card.exp), today()) || outcome === 'expired_card') throw new HttpError(402, 'expired_card');
      if (outcome === 'declined') throw new HttpError(402, 'card_declined');
      if (outcome === 'insufficient_funds') throw new HttpError(402, 'insufficient_funds');
      const order = newOrder();
      if (outcome === 'requires_3ds' || outcome === 'fails_3ds') {
        order.cardOutcome = outcome;
        return { status: 202, json: { status: 'requires_action', orderId: order.id, actionUrl: `/api/orders/${order.id}/3ds`, price: p } };
      }
      settle(cart, order);
      return json({ status: 'paid', orderId: order.id, price: p });
    },
    'POST /api/orders/:id/3ds': ({ params, body }) => {
      const order = orders.get(params.id ?? '');
      if (!order) throw new HttpError(404, 'order_not_found');
      if (order.status !== 'pending_3ds') throw new HttpError(409, 'order_not_pending');
      if (str(body.outcome) !== 'complete') {
        order.status = 'failed';
        throw new HttpError(402, 'authentication_failed');
      }
      if (order.cardOutcome === 'fails_3ds') {
        order.status = 'failed';
        throw new HttpError(402, 'card_declined');
      }
      settle(cartOf(order.cartId), order);
      return json({ status: 'paid', orderId: order.id, price: order.price });
    },
    'GET /api/orders/:id': ({ params }) => {
      const order = orders.get(params.id ?? '');
      if (!order) throw new HttpError(404, 'order_not_found');
      return json({ id: order.id, status: order.status, price: order.price });
    },
    'GET /api/gift-cards/:code': ({ params }) => {
      const balance = giftCards.get((params.code ?? '').toUpperCase());
      if (balance === undefined) throw new HttpError(404, 'gift_card_unknown');
      return json({ code: (params.code ?? '').toUpperCase(), balance });
    },
    // Fixture controls: move the clock, then sweep for abandoned carts.
    'POST /api/clock/advance': ({ body }) => {
      clock += num(body.minutes) * 60_000;
      return json({ now: new Date(clock).toISOString() });
    },
    'POST /api/abandoned/sweep': ({ body }) => {
      const idle = num(body.olderThanMinutes, 60) * 60_000;
      let sent = 0;
      for (const cart of carts.values()) {
        if (cart.done || cart.reminded || !cart.email || cart.items.length === 0 || clock - cart.lastActivity < idle) continue;
        cart.reminded = true;
        outbox.push({ to: cart.email, subject: 'You left something in your cart', link: `/api/carts/${cart.id}` });
        sent++;
      }
      return json({ sent });
    },
    'GET /api/outbox': () => json({ messages: outbox }),
  };
}

const json = (value: unknown) => ({ json: value });

/** Start the fixture shop on a free local port. */
export function startFixture(opts: ShopOptions = {}): Promise<RunningFixture> {
  return listen(makeHandler(createShopRoutes(opts), new URL('./index.html', import.meta.url)));
}
