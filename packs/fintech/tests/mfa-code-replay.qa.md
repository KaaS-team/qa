---
id: mfa-code-replay
flow: mfa
tags: fintech, mfa, negative
---
# A code works once

## Preconditions

- A user has MFA on

## Steps

1. Sign in and enter the current code
2. Sign in again and enter the same code

## Expectations

- The first sign-in works
- The second shows that the code was already used
