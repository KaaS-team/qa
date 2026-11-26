---
id: mfa-login
flow: mfa
tags: fintech, mfa, smoke
---
# Sign-in asks for a code and accepts the right one

## Preconditions

- A user has MFA on, with the setup key saved in the test data

## Steps

1. Sign in with the password (data: alice.password)
2. Enter the current code from the setup key
3. Open the account page

## Expectations

- The password alone does not sign the user in
- The right code opens a session
- The account page loads
