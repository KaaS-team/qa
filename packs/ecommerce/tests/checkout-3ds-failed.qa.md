---
id: checkout-3ds-failed
flow: payments
tags: ecommerce, payments, 3ds
---
# 3-D Secure challenge fails

## Preconditions

- The shop is open with an empty cart

## Steps

1. Add 1 Hoodie to the cart
2. Pay with the 3-D Secure test card (data: cards.threeDs)
3. Fail the 3-D Secure challenge

## Expectations

- The shop shows that authentication failed
- The order is not paid
- The same cart can be paid again with another card
