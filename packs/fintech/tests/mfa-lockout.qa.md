---
id: mfa-lockout
flow: mfa
tags: fintech, mfa, negative
---
# Repeated wrong codes lock the account

## Preconditions

- A user has MFA on

## Steps

1. Sign in with the password
2. Enter a wrong code (data: mfa.badCode) five times
3. Enter the right code
4. Sign in with the password again

## Expectations

- The first four wrong codes are refused
- The fifth shows that the account is locked
- The right code does not help once locked
- A new sign-in is refused as locked
