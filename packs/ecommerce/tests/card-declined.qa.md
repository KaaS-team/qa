---
id: card-declined
flow: payments
tags: ecommerce, payments, negative
---
# Declined and expired cards are refused

## Preconditions

- The shop is open with an empty cart

## Steps

1. Add 1 Hoodie to the cart
2. Pay with the declined test card (data: cards.declined)
3. Pay with the insufficient funds test card (data: cards.insufficient)
4. Pay with the expired test card (data: cards.expiredCard)
5. Pay with the good test card but an expiry in the past (data: cards.pastExpiry)

## Expectations

- Each attempt shows its own error: declined, insufficient funds, expired card, expired card
- No order is created as paid
