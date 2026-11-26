---
id: gift-card-partial
flow: payments
tags: ecommerce, gift-card
---
# A gift card pays part of an order

## Preconditions

- The shop is open with an empty cart

## Steps

1. Add 1 Hoodie to the cart
2. Apply the 25.00 gift card (data: gift.small)
3. Pay the rest with the good test card (data: cards.good)

## Expectations

- The gift card is applied after tax and shipping
- The card is charged the rest
- The gift card balance drops to zero
