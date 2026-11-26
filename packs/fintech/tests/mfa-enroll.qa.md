---
id: mfa-enroll
flow: mfa
tags: fintech, mfa, smoke
---
# A user turns on an authenticator app

## Preconditions

- A signed-in user has no MFA

## Steps

1. Open security settings
2. Start authenticator setup and read the setup key
3. Enter a wrong code
4. Enter the current code from the setup key
5. Sign out and sign in with the password

## Expectations

- The wrong code is refused
- The right code turns MFA on and shows four recovery codes
- The next sign-in asks for a code
