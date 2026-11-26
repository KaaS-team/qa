/** Fixture SaaS app for the saas pack: sign-up, invites, roles and billing. In memory and deterministic. */
import { HttpError, listen, makeHandler, str, type Ctx, type Routes, type RunningFixture } from '../../server.ts';

export type Role = 'owner' | 'admin' | 'member' | 'viewer';
export type Plan = 'free' | 'pro' | 'team';

export const PLANS: Record<Plan, { seats: number; price: number }> = {
  free: { seats: 1, price: 0 },
  pro: { seats: 5, price: 2900 },
  team: { seats: 25, price: 9900 },
};
const PLAN_ORDER: Plan[] = ['free', 'pro', 'team'];
const INVITE_DAYS = 7;

/** What each role may do. Billing is owner only. Admins cannot hand out the owner role. */
export const CAN: Record<Role, { read: boolean; write: boolean; invite: boolean; roles: boolean; billing: boolean }> = {
  owner: { read: true, write: true, invite: true, roles: true, billing: true },
  admin: { read: true, write: true, invite: true, roles: true, billing: false },
  member: { read: true, write: true, invite: false, roles: false, billing: false },
  viewer: { read: true, write: false, invite: false, roles: false, billing: false },
};

interface User { id: string; email: string; password: string; verified: boolean }
interface Org { id: string; name: string; plan: Plan; members: Map<string, Role>; projects: string[]; invoices: { plan: Plan; amount: number }[] }
interface Invite { token: string; orgId: string; email: string; role: Role; sentAt: number; used: boolean }

const ROLES = Object.keys(CAN) as Role[];
const PAYING_CARDS = new Set(['4242424242424242']);

export function createSaasRoutes(): Routes {
  let clock = Date.parse('2026-11-26T09:00:00Z');
  const users = new Map<string, User>();
  const orgs = new Map<string, Org>();
  const sessions = new Map<string, string>();
  const invites = new Map<string, Invite>();
  const outbox: { to: string; kind: string; token: string }[] = [];

  const userByEmail = (email: string) => [...users.values()].find((u) => u.email === email);
  const orgOf = (id: string) => {
    const org = orgs.get(id);
    if (!org) throw new HttpError(404, 'org_not_found');
    return org;
  };
  /** The signed-in member of an org, with their role. */
  const actor = (org: Org, session: unknown): { user: User; role: Role } => {
    const userId = sessions.get(str(session));
    if (!userId) throw new HttpError(401, 'not_signed_in');
    const role = org.members.get(userId);
    if (!role) throw new HttpError(403, 'not_a_member');
    return { user: users.get(userId) as User, role };
  };
  const allow = (role: Role, what: keyof (typeof CAN)['owner']) => {
    if (!CAN[role][what]) throw new HttpError(403, 'forbidden');
  };
  const seatsUsed = (org: Org) =>
    org.members.size + [...invites.values()].filter((i) => i.orgId === org.id && !i.used && !expired(i)).length;
  const expired = (i: Invite) => clock - i.sentAt > INVITE_DAYS * 86_400_000;
  const sessionOf = (ctx: Ctx) => ctx.body.session ?? ctx.query.get('session');
  const json = (value: unknown, status = 200) => ({ status, json: value });
  const login = (user: User) => {
    const token = `sess-${sessions.size + 1}`;
    sessions.set(token, user.id);
    return token;
  };

  return {
    'POST /api/signup': ({ body }) => {
      const email = str(body.email).toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(422, 'email_invalid');
      if (str(body.password).length < 8) throw new HttpError(422, 'password_too_short');
      if (userByEmail(email)) throw new HttpError(409, 'email_taken');
      const user: User = { id: `user-${users.size + 1}`, email, password: str(body.password), verified: false };
      users.set(user.id, user);
      const org: Org = { id: `org-${orgs.size + 1}`, name: str(body.orgName) || 'My team', plan: 'free', members: new Map([[user.id, 'owner']]), projects: [], invoices: [] };
      orgs.set(org.id, org);
      outbox.push({ to: email, kind: 'verify', token: `verify-${user.id}` });
      return json({ userId: user.id, orgId: org.id, verified: false }, 201);
    },
    'POST /api/verify': ({ body }) => {
      const user = [...users.values()].find((u) => `verify-${u.id}` === str(body.token));
      if (!user) throw new HttpError(422, 'token_invalid');
      user.verified = true;
      return json({ verified: true });
    },
    'POST /api/login': ({ body }) => {
      const user = userByEmail(str(body.email).toLowerCase());
      if (!user || user.password !== str(body.password)) throw new HttpError(401, 'invalid_credentials');
      if (!user.verified) throw new HttpError(403, 'email_unverified');
      const orgId = [...orgs.values()].find((o) => o.members.has(user.id))?.id ?? null;
      return json({ session: login(user), userId: user.id, orgId });
    },
    'POST /api/orgs/:id/invites': (ctx) => {
      const org = orgOf(ctx.params.id ?? '');
      const { role } = actor(org, ctx.body.session);
      allow(role, 'invite');
      const email = str(ctx.body.email).toLowerCase();
      const inviteRole = str(ctx.body.role) as Role;
      if (!ROLES.includes(inviteRole)) throw new HttpError(422, 'role_invalid');
      if (inviteRole === 'owner' && role !== 'owner') throw new HttpError(403, 'forbidden');
      const existing = userByEmail(email);
      if (existing && org.members.has(existing.id)) throw new HttpError(409, 'already_member');
      if ([...invites.values()].some((i) => i.orgId === org.id && i.email === email && !i.used && !expired(i))) throw new HttpError(409, 'invite_exists');
      if (seatsUsed(org) >= PLANS[org.plan].seats) throw new HttpError(402, 'seat_limit_reached');
      const invite: Invite = { token: `invite-${invites.size + 1}`, orgId: org.id, email, role: inviteRole, sentAt: clock, used: false };
      invites.set(invite.token, invite);
      outbox.push({ to: email, kind: 'invite', token: invite.token });
      return json({ invited: email, role: inviteRole }, 201);
    },
    'POST /api/invites/accept': ({ body }) => {
      const invite = invites.get(str(body.token));
      if (!invite) throw new HttpError(422, 'token_invalid');
      if (invite.used) throw new HttpError(409, 'invite_used');
      if (expired(invite)) throw new HttpError(410, 'invite_expired');
      let user = userByEmail(invite.email);
      if (user && user.password !== str(body.password)) throw new HttpError(401, 'invalid_credentials');
      if (!user) {
        if (str(body.password).length < 8) throw new HttpError(422, 'password_too_short');
        // The invite email proves the address, so the new account starts verified.
        user = { id: `user-${users.size + 1}`, email: invite.email, password: str(body.password), verified: true };
        users.set(user.id, user);
      }
      orgOf(invite.orgId).members.set(user.id, invite.role);
      invite.used = true;
      return json({ orgId: invite.orgId, role: invite.role, session: login(user) });
    },
    'GET /api/orgs/:id/members': (ctx) => {
      const org = orgOf(ctx.params.id ?? '');
      actor(org, sessionOf(ctx));
      return json({ members: [...org.members].map(([id, role]) => ({ id, email: users.get(id)?.email, role })) });
    },
    'POST /api/orgs/:id/members/:userId/role': (ctx) => {
      const org = orgOf(ctx.params.id ?? '');
      const { role } = actor(org, ctx.body.session);
      allow(role, 'roles');
      const target = ctx.params.userId ?? '';
      const next = str(ctx.body.role) as Role;
      const current = org.members.get(target);
      if (!current) throw new HttpError(404, 'member_not_found');
      if (!ROLES.includes(next)) throw new HttpError(422, 'role_invalid');
      if ((next === 'owner' || current === 'owner') && role !== 'owner') throw new HttpError(403, 'forbidden');
      if (current === 'owner' && next !== 'owner' && [...org.members.values()].filter((r) => r === 'owner').length === 1) throw new HttpError(409, 'last_owner');
      org.members.set(target, next);
      return json({ userId: target, role: next });
    },
    'POST /api/orgs/:id/projects': (ctx) => {
      const org = orgOf(ctx.params.id ?? '');
      allow(actor(org, ctx.body.session).role, 'write');
      org.projects.push(str(ctx.body.name));
      return json({ projects: org.projects }, 201);
    },
    'GET /api/orgs/:id/billing': (ctx) => {
      const org = orgOf(ctx.params.id ?? '');
      allow(actor(org, sessionOf(ctx)).role, 'billing');
      return json({ plan: org.plan, seats: PLANS[org.plan].seats, seatsUsed: seatsUsed(org), invoices: org.invoices });
    },
    'POST /api/orgs/:id/billing/plan': (ctx) => {
      const org = orgOf(ctx.params.id ?? '');
      allow(actor(org, ctx.body.session).role, 'billing');
      const plan = str(ctx.body.plan) as Plan;
      if (!PLANS[plan]) throw new HttpError(422, 'plan_unknown');
      if (plan === org.plan) throw new HttpError(409, 'already_on_plan');
      if (seatsUsed(org) > PLANS[plan].seats) throw new HttpError(409, 'too_many_seats');
      const upgrade = PLAN_ORDER.indexOf(plan) > PLAN_ORDER.indexOf(org.plan);
      if (upgrade) {
        const card = (ctx.body.card ?? {}) as { number?: string };
        if (!PAYING_CARDS.has(card.number ?? '')) throw new HttpError(402, 'card_declined');
        org.invoices.push({ plan, amount: PLANS[plan].price });
      }
      org.plan = plan;
      return json({ plan, seats: PLANS[plan].seats });
    },
    'POST /api/clock/advance': ({ body }) => {
      clock += (typeof body.days === 'number' ? body.days : 0) * 86_400_000;
      return json({ now: new Date(clock).toISOString() });
    },
    'GET /api/outbox': ({ query }) => json({ messages: outbox.filter((m) => !query.get('to') || m.to === query.get('to')) }),
  };
}

/** Start the fixture app on a free local port. */
export function startFixture(): Promise<RunningFixture> {
  return listen(makeHandler(createSaasRoutes(), new URL('./index.html', import.meta.url)));
}
