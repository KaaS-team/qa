---
id: signup-validation
flow: onboarding
tags: saas, signup, negative
---
# Sign-up refuses bad input

## Preconditions

- No account exists for the owner email

## Steps

1. Sign up with an invalid email (data: invalid.email)
2. Sign up with the owner email and a short password (data: invalid.shortPassword)
3. Sign up with the owner email and a good password (data: owner.password)
4. Sign up again with the same email

## Expectations

- The invalid email is refused
- The short password is refused
- The good sign-up works
- The repeated email is refused as taken
