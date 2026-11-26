---
id: checkout-3ds-declined
flow: payments
tags: ecommerce, payments, 3ds
---
# A card that fails after 3-D Secure is declined

## Preconditions

- The shop is open with an empty cart

## Steps

1. Add 1 Hoodie to the cart
2. Pay with the card that fails after authentication (data: cards.threeDsFails)
3. Complete the 3-D Secure challenge

## Expectations

- The order is declined even though the challenge completed
