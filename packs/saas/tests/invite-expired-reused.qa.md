---
id: invite-expired-reused
flow: invites
tags: saas, invites, negative
---
# An invite works once and expires

## Preconditions

- The owner is signed in on the Pro plan

## Steps

1. Invite the member email and accept it (data: member.password)
2. Open the same invite link again
3. Invite the viewer email (data: viewer.email)
4. Wait 8 days
5. Open the viewer invite link

## Expectations

- The reused link shows that the invite was used
- The old link shows that the invite expired
