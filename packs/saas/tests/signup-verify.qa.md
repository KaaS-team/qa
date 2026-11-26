---
id: signup-verify
flow: onboarding
tags: saas, smoke, signup
---
# A new user signs up and verifies their email

## Preconditions

- No account exists for the owner email

## Steps

1. Open the sign-up page
2. Sign up with the owner email and password (data: owner.password)
3. Try to sign in before verifying
4. Open the latest email to the owner and click the verify link
5. Sign in again

## Expectations

- The page asks the user to check their email
- Sign-in is refused until the email is verified
- After verifying, sign-in works and lands in the new workspace
