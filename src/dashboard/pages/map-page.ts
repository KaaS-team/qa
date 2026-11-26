/**
 * App map: the knowledge graph exploration built, as features, routes and logins, with which features
 * have tests and which are gaps.
 */
import { attention, chip, empty, html, pageHeader, stat, table, type Html, type Row } from '../html.ts';
import type { Store } from '../data.ts';
import { card, tabs, when, type Page } from '../layout.ts';
import { readMap, type MapRoute } from './map-data.ts';
import { readSetup } from './setup-config.ts';

const SHOW = ['all', 'gaps', 'covered'] as const;
type Show = (typeof SHOW)[number];

/** Routes as a tree by path, so /account/returns sits under /account. */
function routeTree(routes: MapRoute[]): Html {
  const sorted = [...routes].sort((a, b) => a.route.path.localeCompare(b.route.path));
  const depth = (p: string) => (p === '/' ? 0 : p.split('/').filter(Boolean).length);
  const name = (id: string) => routes.find((r) => r.route.id === id)?.route.title ?? id;
  return html`<ul class="dash-tree" aria-label="Routes by path">
${sorted.map((r) => {
  const d = Math.min(depth(r.route.path), 4);
  return html`<li data-depth="${String(d)}">
<div class="dash-tree-row">
<span class="ui-mono dash-tree-path">${r.route.path}</span>
<span class="dash-strong">${r.route.title ?? r.route.id}</span>
${r.route.requires_login ? chip('Sign-in needed', 'info') : ''}
${r.features.length ? html`<span class="ui-muted dash-tree-meta">${r.features.join(', ')}</span>` : html`<span class="ui-muted dash-tree-meta">No feature</span>`}
</div>
${r.into.length || r.out.length ? html`<p class="dash-tree-edges ui-muted">${[...r.into.map((e) => `From ${name(e.from)}: ${e.action}`), ...r.out.map((e) => `To ${name(e.to)}: ${e.action}`)].join(' · ')}</p>` : ''}
</li>`;
})}
</ul>`;
}

export function mapPage(store: Store, showParam: string): Page {
  const show: Show = (SHOW as readonly string[]).includes(showParam) ? (showParam as Show) : 'all';
  const map = readMap(store);
  const { setup } = readSetup(store.root);
  const base = { title: 'App map', section: '/map', crumbs: [{ label: 'App map' }] };

  if (!map.knowledge) {
    const url = setup.app?.url ?? 'https://your-app.example.com';
    return {
      ...base,
      body: html`${pageHeader('App map', 'The routes, features and sign-in pages kaas-qa found in your app.')}
${map.error ? attention('The app map cannot be shown', map.error, 'fail') : ''}
<div class="ui-card">${empty(
        map.error ? 'Rebuild the map' : 'No map yet',
        `Exploration opens your app, follows its links and records each route, feature and sign-in page. Run kaas-qa explore --url ${url} in your repo, then reload this page.`,
        setup.app ? undefined : { label: 'Set your app URL first', href: '/setup/app' },
      )}</div>`,
    };
  }

  const k = map.knowledge;
  const covered = map.features.filter((f) => f.tests.length > 0);
  const gaps = map.features.filter((f) => f.tests.length === 0);
  const pct = map.features.length ? Math.round((covered.length / map.features.length) * 100) : 0;
  const shown = (show === 'gaps' ? gaps : show === 'covered' ? covered : map.features).sort(
    (a, b) => (a.tests.length === 0 ? 0 : 1) - (b.tests.length === 0 ? 0 : 1) || b.risk - a.risk || a.name.localeCompare(b.name),
  );

  const featureRows: Row[] = shown.map((f) => ({
    status: f.tests.length ? undefined : 'wait',
    cells: [
      html`<span class="dash-strong">${f.name}</span> <span class="ui-mono ui-muted">${f.id}</span>`,
      f.tests.length ? chip('Covered', 'pass') : chip('Gap', 'wait'),
      { content: html`${f.routes.map((r, i) => html`${i ? ', ' : ''}<span class="ui-mono">${r.path}</span>`)}${f.needsLogin ? html` ${chip('Sign-in', 'info')}` : ''}`, wrap: true },
      {
        content: f.tests.length
          ? html`${f.tests.map((t, i) => html`${i ? ', ' : ''}<a href="/cases/${encodeURIComponent(t.id)}">${t.title}</a>`)}`
          : html`<span class="ui-muted">No test reaches this feature</span>`,
        wrap: true,
      },
      { content: String(f.commits), num: true },
    ],
  }));

  const loginRows: Row[] = k.logins.map((l) => {
    const configured = setup.logins.find((s) => s.id === l.id || s.secret_ref === l.secret_ref);
    const page = k.routes.find((r) => r.id === l.route);
    return {
      status: configured ? undefined : 'wait',
      cells: [
        html`<span class="dash-strong">${configured?.persona ?? l.persona}</span>`,
        page ? html`<span class="ui-mono">${page.path}</span>` : html`<span class="ui-muted">Unknown</span>`,
        html`<span class="ui-mono">${l.secret_ref}</span>`,
        configured
          ? html`${chip('In setup', 'pass')}${configured.totp_ref ? html` ${chip('Two-factor')}` : ''}`
          : html`<a href="/setup/logins?persona=${encodeURIComponent(l.persona)}&amp;ref=${encodeURIComponent(l.secret_ref)}#login-form">Add to setup</a>`,
      ],
    };
  });

  const behind = k.routes.filter((r) => r.requires_login).length;
  const loginsMissing = k.logins.filter((l) => !setup.logins.some((s) => s.id === l.id || s.secret_ref === l.secret_ref)).length;

  return {
    ...base,
    body: html`${pageHeader(
      'App map',
      html`What exploration found in <span class="dash-strong">${k.app}</span> on ${when(k.generated_at)} UTC.`,
      html`<a class="ui-button" href="/coverage">See coverage gap todos</a>`,
    )}
<div class="ui-grid">
${stat('Features with tests', `${pct}%`, `${covered.length} of ${map.features.length} features`, pct >= 80 ? 'pass' : 'wait')}
${stat('Gaps', String(gaps.length), gaps.length ? 'Features no test reaches' : 'Every feature has a test', gaps.length ? 'wait' : 'pass')}
${stat('Routes', String(k.routes.length), `${behind} behind sign-in${map.orphans.length ? `, ${map.orphans.length} with no feature` : ''}`)}
${stat('Test logins', String(k.logins.length), loginsMissing ? `${loginsMissing} not in setup yet` : 'All in setup', loginsMissing ? 'wait' : undefined)}
</div>
<section class="ui-card" aria-labelledby="features-title">
<div class="ui-card-header"><h2 id="features-title">Features</h2>${tabs('Show features', [
      { label: 'All', href: '/map', current: show === 'all', count: map.features.length },
      { label: 'Gaps', href: '/map?show=gaps', current: show === 'gaps', count: gaps.length },
      { label: 'Covered', href: '/map?show=covered', current: show === 'covered', count: covered.length },
    ])}</div>
${table(
  show === 'gaps' ? 'Features without tests' : show === 'covered' ? 'Features with tests' : 'Features, gaps first',
  [{ label: 'Feature' }, { label: 'Coverage' }, { label: 'Routes', wide: true }, { label: 'Tests' }, { label: 'Changes, 90 days', num: true, wide: true }],
  featureRows,
  empty(show === 'gaps' ? 'No gaps' : show === 'covered' ? 'No feature has a test yet' : 'No features found', show === 'gaps' ? 'Every feature in the map has at least one test.' : show === 'covered' ? 'Write a plain-English test whose flow names a feature, and it shows here.' : 'Exploration found routes but could not group them into features.'),
)}
</section>
<div class="dash-split dash-split-even">
${card('Routes', html`<div class="ui-card-body">${routeTree(map.routes)}</div>`)}
${card(
  'Sign-in pages',
  table(
    'Sign-in pages found by exploration',
    [{ label: 'Persona' }, { label: 'Page' }, { label: 'Credentials from', wide: true }, { label: 'Setup' }],
    loginRows,
    empty('No sign-in pages found', 'Exploration did not find a login form. Add a test login in setup if your app needs one.', { label: 'Add a test login', href: '/setup/logins', size: 'sm' }),
  ),
)}
</div>`,
  };
}
