---
id: promo-rejected
flow: checkout
tags: ecommerce, promo
---
# Bad promo codes are refused

## Preconditions

- The shop is open with an empty cart

## Steps

1. Add 1 T-shirt to the cart
2. Apply the expired promo code (data: promo.expired)
3. Apply the minimum spend promo code (data: promo.minimum)

## Expectations

- The expired code shows that it has expired
- The minimum spend code shows that the cart is under the minimum
- The total is unchanged
