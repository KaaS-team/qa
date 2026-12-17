# web

The Agentic QA web app. Astro, static output, served beside the dashboard and reading its `/api/v1`.

## Theme

`src/vendor/kaas/` is copied from kaas.team (commit d236835) and never edited here:

- `base.css`: the tokens (`--page`, `--surface`, `--ink`, `--muted`, `--line`, `--pass`, `--fail`, `--wait`) and the Geist type.
- `ui/`: Bar, Chip, Icon, Log, Sidebar and Swap. The kaas.team Chart, Kpi, Screen and Window components drive its marketing demos, so they stay there; build app versions on the same tokens in `src/components/`.

To refresh, copy the same files again from kaas.team and note the new commit here. Do not fork the tokens: a new colour or size belongs in kaas.team first.

## Run it

Its own npm project, apart from the CLI package. Node 22.23 or later.

```sh
cd web
npm ci
npm run dev     # proxies /api to kaas-qa dashboard on 127.0.0.1:4410, or KAAS_QA_DASHBOARD
npm run check   # astro build, then scripts/check-dist.ts checks every page for the CSP and no inline CSS or script
```

`.github/workflows/web.yml` (staged in `ci/web.yml` until a maintainer moves it) runs `npm ci` and `npm run check` when `web/` changes and uploads `dist/`.

## Pages

Each folder in `src/pages/` is one nav item. Its `index.astro` exports the item, and the sidebar finds it by glob (`src/lib/nav.ts`), so nothing lists pages by hand:

```astro
---
import App from '../../layouts/App.astro';
export const nav = { label: 'Runs', order: 20, icon: 'play' };
---
<App title={nav.label}>...</App>
```

`order` is unique, lower first; `icon` is a name from `ui/Icon.astro`. A folder starting with `_` or `[` is not a nav item. Ticket A17 builds the shell and nav discovery and leaves an empty state in each folder; each B ticket owns its page folder.

## Shell

- `src/layouts/App.astro`: the page frame, the CSP meta tag, the sidebar and the top bar.
- `src/components/shell/`: `Nav` (real links, drawn like `ui/Sidebar`, which is a static demo picture), `TopBar` (title, page actions, theme switch) and `Empty` (the empty state).
- `src/styles/app.css`: the shell layout and the dark theme, which redefines the kaas.team tokens and adds none.
- `public/theme.js`: applies the saved light or dark choice before paint; no choice follows the system.

## Data and CSP

Pages are static and fetch from `/api/v1` on the dashboard server in the browser, through `getJson` in `src/lib/api.ts`, which returns failures as values so a page can show its empty state. The CSP allows only same-origin scripts, styles, fonts and requests, so every style lives in a `<style>` block or a CSS file that the build emits as a file, never a `style` attribute, and every script is a file.
