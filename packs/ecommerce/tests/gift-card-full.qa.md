---
id: gift-card-full
flow: payments
tags: ecommerce, gift-card
---
# A gift card can pay the whole order

## Preconditions

- The shop is open with an empty cart

## Steps

1. Add 1 Mug to the cart
2. Apply the large gift card (data: gift.big)
3. Pay without entering a card

## Expectations

- The order is paid with no card
- The gift card keeps the unused balance
