---
id: passkey-register-login
flow: passkeys
tags: fintech, passkeys, smoke
---
# A user adds a passkey and signs in with it

## Preconditions

- A signed-in user has no passkey
- The browser has a virtual authenticator

## Steps

1. Add a virtual authenticator to the browser
2. Open security settings and add a passkey
3. Sign out
4. Sign in with the passkey (data: alice.email)

## Expectations

- The passkey is saved
- The passkey signs the user in with no password
- The account page loads
