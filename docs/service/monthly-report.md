# Monthly report template

Sent in the first week of each month. Keep it to two pages. Copy the headings below.

```
# QA report: <month> <year>

## Summary
Three sentences: how coverage moved, what we found, what we need from you.

## Coverage
- Flows on the list: <n>
- Flows covered: <n> (<percent> percent)
- Flows added this month: <n>
- Flows out of scope: <n>, with reasons

## Runs
- Nightly runs: <n>
- Green nights: <n>
- Nights with something that needed you: <n>

## Findings
| Date | Flow | What broke | Label | State |
| --- | --- | --- | --- | --- |
Labels are real bug, test is stale, flaky or environment.

## Health of the tests
- Tests healed: <n>
- Flaky tests fixed: <n>
- Share of failures that were real bugs: <percent>

## Time to answer
- Median time from failure to engineer label: <time>
- Median time from real bug to alert: <time>

## Risks
Flows that are hard to test, areas that change often, and anything blocking us.

## Next month
Flows we will add, and decisions we need from you.
```

## Rules for the report

- Plain language. No jargon without a one line meaning.
- Every number links to evidence or to the flow list.
- Findings are listed even when fixed.
