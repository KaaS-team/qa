# The KaaS QA service

This is the service a buyer gets. An engineer from KaaS works with you, and kaas-qa does the repeat work. You get tests that run in your own repo, a morning digest, and a monthly report. This page is the map. Each part has its own page.

## What you get

- Week 0: you give us access. See [Week 0 access checklist](week-0-access.md).
- Week 2: your critical flows are covered. See [Coverage plan](coverage-plan.md).
- Week 8: at least 80 percent of your flows are covered. Same page.
- Every failure is checked by an engineer before anyone is alerted. See [Triage](triage.md).
- A digest lands every night by 08:00 in your time zone. See [Nightly digest](nightly-digest.md).
- A short check-in every week. See [The weekly loop](weekly-loop.md).
- A report every month. See [Monthly report template](monthly-report.md).
- A clean exit if you leave. See [Offboarding](offboarding.md).

## What you own

The tests are plain Playwright specs in your repo. You own them from day one. If the service ends, the tests still run.

## What this service does not cover

This folder holds no prices. Ask your KaaS contact for terms.

## Words we use

- **Flow**: one path a user takes, such as sign up or check out.
- **Critical flow**: a flow that costs you money or trust when it breaks.
- **Triage**: an engineer looks at a failure and decides what it is.
- **Digest**: the nightly summary of what ran and what needs you.
