---
id: promo-then-voucher
flow: checkout
tags: ecommerce, promo
---
# A promo code applies before a voucher

## Preconditions

- The shop is open with an empty cart

## Steps

1. Add 2 T-shirts to the cart
2. Apply the promo code (data: promo.valid)
3. Apply the voucher (data: promo.voucher)
4. Choose the US-CA region

## Expectations

- The promo takes 10 percent off 50.00, which is 5.00
- The voucher takes 5.00 off the 45.00 left
- The total shows the voucher came after the promo
