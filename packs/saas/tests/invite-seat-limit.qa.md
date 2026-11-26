---
id: invite-seat-limit
flow: invites
tags: saas, invites, billing
---
# The seat limit blocks an invite until the plan is upgraded

## Preconditions

- The owner is signed in on the Free plan

## Steps

1. Invite the member email (data: member.email)
2. Upgrade to the Pro plan with the good test card (data: cards.good)
3. Invite the member email again

## Expectations

- The first invite shows that the seat limit is reached
- The second invite is sent
