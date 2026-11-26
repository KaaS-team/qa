---
id: free-shipping-threshold
flow: checkout
tags: ecommerce, shipping
---
# Free shipping starts at the regional threshold

## Preconditions

- The shop is open with an empty cart

## Steps

1. Add 1 Hoodie and 2 T-shirts to the cart
2. Choose US-CA and read the shipping
3. Apply the promo code (data: promo.valid)

## Expectations

- Shipping is free at 110.00 in US-CA
- Shipping is 5.00 once the promo takes the cart to 99.00, because shipping is judged after the promo
