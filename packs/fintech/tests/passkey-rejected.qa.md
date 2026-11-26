---
id: passkey-rejected
flow: passkeys
tags: fintech, passkeys, negative
---
# Bad passkey sign-ins are refused

## Preconditions

- A user has a passkey
- The browser has a virtual authenticator

## Steps

1. Sign in with a passkey whose signature was changed
2. Sign in with a different authenticator the site has never seen
3. Sign in with the real passkey
4. Replay the same sign-in response

## Expectations

- The changed signature is refused
- The unknown authenticator is refused
- The real passkey works
- The replay is refused
