---
id: abandoned-cart-paid
flow: retention
tags: ecommerce, abandoned-cart
---
# A paid cart gets no reminder

## Preconditions

- The shop is open with an empty cart

## Steps

1. Start a cart with the shopper email (data: shopper.email)
2. Add 1 Mug to the cart
3. Pay with the good test card (data: cards.good)
4. Wait 2 hours
5. Run the abandoned cart sweep

## Expectations

- No reminder email is sent
