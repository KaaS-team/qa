---
id: checkout-3ds-complete
flow: payments
tags: ecommerce, payments, 3ds
---
# 3-D Secure challenge completes

## Preconditions

- The shop is open with an empty cart

## Steps

1. Add 1 Hoodie to the cart
2. Pay with the 3-D Secure test card (data: cards.threeDs)
3. Complete the 3-D Secure challenge

## Expectations

- The shop asks for authentication before it takes payment
- The order is paid after the challenge completes
