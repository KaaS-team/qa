---
id: voucher-single-use
flow: checkout
tags: ecommerce, voucher
---
# A voucher works once

## Preconditions

- The shop is open with an empty cart

## Steps

1. Add 1 Hoodie to the cart and apply the voucher (data: promo.voucher)
2. Pay with the good test card (data: cards.good)
3. Start a second cart with 1 Hoodie
4. Apply the same voucher again

## Expectations

- The first order is paid
- The second cart refuses the voucher as already used
