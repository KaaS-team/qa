---
id: invite-accept
flow: invites
tags: saas, invites, smoke
---
# An invited user joins the workspace

## Preconditions

- The owner is signed in on the Pro plan

## Steps

1. Invite the member email as a member (data: member.email)
2. Open the latest email to the member and click the invite link
3. Set a password (data: member.password) and accept
4. Open the members page

## Expectations

- The new user lands in the workspace with the member role
- No separate email verification is asked for
- The members page lists the owner and the member
