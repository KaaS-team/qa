/** Admin: users, roles and the audit log, over the ee contract. Operator views. */
import { attention, chip, empty, html, pageHeader, table, type Row, type Status } from '../html.ts';
import type { Store } from '../data.ts';
import { ACTIONS, GRANTS, ORG_ONLY, ROLES, listPrincipals, readAudit, verifyChain } from '../ee.ts';
import { hrefWith, tabs, when, type Page } from '../layout.ts';

export function usersPage(store: Store): Page {
  const people = listPrincipals(store.root);
  const rows: Row[] = people.map((p) => ({
    cells: [
      html`<span class="dash-strong">${p.name ?? p.id}</span><br><span class="ui-mono ui-muted">${p.id}</span>`,
      p.kind,
      { content: (p.roles ?? []).map((r) => `${r.role} at ${r.scope.kind} ${r.scope.id}`).join(', ') || 'No role', wrap: true },
      (p.teams ?? []).join(', ') || '–',
      p.disabled ? chip('Deprovisioned') : chip('Active', 'pass'),
    ],
  }));
  return {
    title: 'Users',
    section: '/admin/users',
    crumbs: [{ label: 'Admin' }, { label: 'Users' }],
    body: html`${pageHeader('Users', 'People, agents and services, with their role bindings. SCIM keeps this list in step with your identity provider.')}
${table('Users', [{ label: 'Name' }, { label: 'Kind', wide: true }, { label: 'Roles' }, { label: 'Teams', wide: true }, { label: 'State' }], rows, empty('No users yet', 'Connect SSO or SCIM to provision users. Until then the dashboard runs as the local user.'))}`,
  };
}

export function rolesPage(): Page {
  const yes = html`<span class="dash-yes">Yes</span>`;
  const no = html`<span class="ui-muted">No</span>`;
  const rows: Row[] = ACTIONS.map((a) => ({
    cells: [
      html`<span class="ui-mono">${a}</span>${ORG_ONLY.includes(a) ? html` ${chip('Org only', 'info')}` : ''}`,
      ...ROLES.map((r) => (GRANTS[r].includes(a) ? yes : no)),
    ],
  }));
  return {
    title: 'Roles',
    section: '/admin/roles',
    crumbs: [{ label: 'Admin' }, { label: 'Roles' }],
    body: html`${pageHeader('Roles', 'What each built-in role may do. Bindings add up and never remove a grant.')}
${table('Actions granted by each role', [{ label: 'Action' }, ...ROLES.map((r) => ({ label: r[0]?.toUpperCase() + r.slice(1) }))], rows, empty('No roles'))}`,
  };
}

const OUTCOME: Record<string, { label: string; status: Status }> = {
  allow: { label: 'Allowed', status: 'pass' },
  deny: { label: 'Denied', status: 'fail' },
  error: { label: 'Error', status: 'wait' },
};

export function auditPage(store: Store, outcome: string): Page {
  const events = readAudit(store.root);
  const broken = verifyChain(events);
  const key = outcome in OUTCOME ? outcome : 'all';
  const shown = events.filter((e) => key === 'all' || e.outcome === key).slice().reverse();
  const bar = tabs(
    'Filter audit events',
    ['all', 'allow', 'deny', 'error'].map((k) => ({
      label: k === 'all' ? 'All' : (OUTCOME[k]?.label ?? k),
      href: hrefWith('/admin/audit', { outcome: k === 'all' ? undefined : k }),
      current: k === key,
      count: events.filter((e) => k === 'all' || e.outcome === k).length,
    })),
  );
  const rows: Row[] = shown.map((e) => {
    const o = OUTCOME[e.outcome] ?? { label: e.outcome, status: '' };
    const data = Object.entries(e.data ?? {})
      .map(([k, v]) => `${k}=${v}`)
      .join(' ');
    return {
      status: o.status === 'fail' ? 'fail' : undefined,
      cells: [
        { content: String(e.seq), num: true },
        when(e.time),
        html`<span class="ui-mono">${e.actor}</span>`,
        html`<span class="ui-mono">${e.action}</span>`,
        e.resource,
        chip(o.label, o.status),
        e.reason || '–',
        { content: data || '–', wrap: true },
        html`<span class="ui-mono ui-muted" title="${e.hash}">${e.hash.slice(0, 8)}</span>`,
      ],
    };
  });
  const chain = events.length
    ? broken === null
      ? attention('Chain intact', `All ${events.length} events check out against their hashes.`, 'pass')
      : attention('Chain broken', `Event ${broken} does not match its hash. Events from there on cannot be trusted.`, 'fail')
    : '';
  return {
    title: 'Audit log',
    section: '/admin/audit',
    crumbs: [{ label: 'Admin' }, { label: 'Audit log' }],
    body: html`${pageHeader('Audit log', 'Every allowed, denied and failed action, newest first. Each event hashes the one before it.')}
${chain}
${bar}
${table('Audit events', [{ label: 'Seq', num: true }, { label: 'Time (UTC)', wide: true }, { label: 'Actor' }, { label: 'Action' }, { label: 'Resource', wide: true }, { label: 'Outcome' }, { label: 'Reason', wide: true }, { label: 'Detail', wide: true }, { label: 'Hash', wide: true }], rows, empty(events.length ? 'No events match' : 'No audit events yet', events.length ? 'Pick another filter.' : 'Events appear here once actions are recorded.'), 'md')}`,
  };
}
