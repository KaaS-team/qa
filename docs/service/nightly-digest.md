# Nightly digest

A short message, sent every night so it is waiting for you by 08:00 in your time zone. If you run in several zones, we send one per zone you name in week 0.

## What is in it

1. **Headline.** One line: all green, or how many things need you.
2. **Needs you.** Real bugs the engineer confirmed, each with a link to evidence.
3. **Handled.** Tests we healed, flaky tests we fixed, and environment problems, each in one line.
4. **Coverage.** The share of flows covered, and what changed since yesterday.
5. **Next.** Which flows we add tomorrow.

## What is not in it

- Raw logs
- Failures no engineer has looked at
- Anything with a secret in it

## Example

> All critical flows green. 1 item needs you.
>
> Needs you: Checkout fails with a coupon on the second step. First seen last night. Evidence: link.
>
> Handled: 2 tests healed after the new header. 1 flaky test fixed.
>
> Coverage: 71 percent of flows, up 3.

## If the digest is late

We send a note before 08:00 saying why and when it will come. A missing digest with no note is our fault. Tell your engineer.
