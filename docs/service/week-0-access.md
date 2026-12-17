# Week 0 access checklist

Before we write a test, we need a few things from you. Most teams finish this in one or two days. Share secrets through your own secret store. Never paste a password into chat or email.

## Checklist

1. **Repo access.** Add the KaaS engineer to the repo that holds your app, with rights to open pull requests.
2. **A test environment.** Give us a staging or preview URL that is safe to click through. It must not touch real customer data or real payments.
3. **Test accounts.** One account for each role, such as a visitor, a member and an admin. Say what each one can do.
4. **Secrets by reference.** Put logins and keys in your secret store. Give us the names, not the values. kaas-qa keeps references only.
5. **Allowed network paths.** If the environment is private, tell us how to reach it. A tunnel or a private runner works. See the [self-host guide](../self-host.md).
6. **Test data rules.** Tell us what we may create, change or delete, and what we must never touch.
7. **Model credentials.** Choose whether to use your own credentials or the local Claude Code login. Name the credential in config. Do not send the key itself.
8. **Your critical flows.** List the five to ten paths that matter most. Rank them.
9. **Contacts.** Name who gets the digest, who gets paged for a real failure, and who approves changes.
10. **Time zone and quiet hours.** We send the digest by 08:00 in the time zone you give.
11. **Known problems.** List bugs you already know about, so we do not report them as new.

## Done means

- We can open your staging site and log in as each role.
- A first test runs green in your CI.
- You have a named contact for each item in step 9.

## If something is blocked

Tell your engineer in the shared channel. The two week goal starts when steps 1 to 4 are done, so a block here moves the dates.
