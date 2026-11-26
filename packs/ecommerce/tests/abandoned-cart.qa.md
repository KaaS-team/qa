---
id: abandoned-cart
flow: retention
tags: ecommerce, abandoned-cart
---
# An abandoned cart gets one reminder

## Preconditions

- The shop is open with an empty cart

## Steps

1. Start a cart with the shopper email (data: shopper.email)
2. Add 1 Mug to the cart
3. Wait 2 hours without paying
4. Run the abandoned cart sweep twice

## Expectations

- One reminder email goes to the shopper
- The reminder links back to the saved cart
- The second sweep sends nothing
