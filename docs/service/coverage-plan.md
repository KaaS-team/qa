# Coverage plan

We cover your flows in two steps. First the ones that matter most, then the rest.

## Week 2: critical flows

By the end of week 2, every flow on your critical list has a test that passes in your CI. Typical critical flows are sign up, log in, check out, and the main thing your product does.

How we get there:

1. Days 1 to 2: confirm the critical list and write each flow in plain English.
2. Days 3 to 7: run each flow, fix flaky steps, and compile the passing run into a Playwright spec.
3. Days 8 to 10: add the specs to your CI, using the replay cache so CI makes no model calls.
4. Day 10: review the results with you.

## Week 8: 80 percent of flows

By the end of week 8, at least 80 percent of your flows are covered. We count a flow as covered when its test has passed on 10 runs in a row and runs in CI.

How we count:

- The flow list lives in your repo. We agree on it with you in week 1.
- New flows you add later go on the list. The 80 percent is measured against the list as it stands each week.
- A flow we agree not to cover is marked "out of scope" with a reason. It leaves the count.

## Each week in between

- We add the next flows from the list, in order of risk.
- We show the covered share in the weekly check-in.

## If we fall behind

We tell you the same day, say why, and give a new date. Common causes are a broken staging site, missing test accounts, and a flow that changes while we write the test.
