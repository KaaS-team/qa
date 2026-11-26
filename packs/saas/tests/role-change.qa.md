---
id: role-change
flow: roles
tags: saas, roles
---
# Role changes are guarded

## Preconditions

- A workspace has an owner, an admin, a member and a viewer on the Pro plan

## Steps

1. As the member, try to promote the viewer
2. As the admin, promote the viewer to member
3. As the admin, try to make the viewer an owner
4. As the owner, try to demote the only owner

## Expectations

- The member is refused
- The admin can promote the viewer
- The admin cannot grant owner
- The last owner cannot be demoted
