# Triage

No failure alerts you before an engineer has looked at it. A red test alone is not an alert.

## The steps

1. **A test fails.** kaas-qa keeps the evidence: screenshots, console errors, failing requests. Secrets are scrubbed before storage.
2. **The engineer opens the evidence.** They replay the run and compare it with the last green run.
3. **The engineer picks one label:**
   - **Real bug.** Your product is wrong. We write it up and alert your named contact.
   - **Test is stale.** The product changed on purpose. We heal the test and tell you in the digest.
   - **Flaky.** The test failed for a reason unrelated to your product, such as a slow network. We fix it and log it.
   - **Environment.** Staging is down or data is bad. We tell you in the digest, and alert only if it blocks you.
4. **The alert goes out.** For a real bug, it says what broke, how to see it, how bad it is, and what the engineer thinks caused it.

## How fast

- Real bug on a critical flow: alert as soon as it is confirmed, during your working hours.
- Everything else: it goes in the next nightly digest.

## What an alert holds

- The flow name and the step that failed
- A link to the evidence
- The first run where it failed
- The suspected change, if we can find one
- What you need to decide

## What we never do

We never send a raw failure log to your team without a look first. We never change your product code. A heal only changes the test.
