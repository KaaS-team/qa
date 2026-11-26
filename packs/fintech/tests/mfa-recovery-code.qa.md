---
id: mfa-recovery-code
flow: mfa
tags: fintech, mfa
---
# A recovery code signs the user in once

## Preconditions

- A user has MFA on and has saved the recovery codes

## Steps

1. Sign in with the password
2. Use the first recovery code instead of a code
3. Sign in again and use the same recovery code
4. Use the second recovery code

## Expectations

- The first use works
- The same code is refused the second time
- A different recovery code works
