---
id: roles-permissions
flow: roles
tags: saas, roles, smoke
---
# Each role sees only what it may do

## Preconditions

- A workspace has an owner, an admin, a member and a viewer on the Pro plan

## Steps

1. As the viewer, create a project
2. As the member, create a project
3. As the admin, invite a new member
4. As the admin, invite an owner
5. As the admin, open billing

## Expectations

- The viewer is refused
- The member can create the project
- The admin can invite
- The admin cannot hand out the owner role
- The admin cannot open billing
