# Offboarding

If you end the service, you keep everything that matters. This is the plan.

## What you keep

- All Playwright specs, already in your repo
- The plain-English test files
- The flow list
- Evidence bundles for the period of the service, in the format kaas-qa writes
- The replay cache, so CI keeps making no model calls

## Steps

1. **Notice.** Tell your KaaS contact the end date.
2. **Handover week.** The engineer writes a handover note: how to run the tests, how to heal a stale one, and the known flaky areas.
3. **Export.** We confirm your repo holds every spec and test file. We hand over the evidence bundles.
4. **Access removal.** You remove our repo access. We remove your test accounts, tunnels and runners from our side, and confirm in writing.
5. **Secrets.** Rotate any credential we used. We hold references only, but rotate anyway.
6. **Data deletion.** We delete any copies of your evidence we hold within 30 days of the end date, and confirm in writing.
7. **Final report.** One last monthly report, plus the handover note.

## After you leave

The tests keep running in your CI with no model calls. Healing a stale test needs a model. You can use your own credentials, as in the [self-host guide](../self-host.md).

## Coming back

If you return, we start from your repo and skip week 0 steps that still hold.
