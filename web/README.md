# web

The Agentic QA web app. Astro, static output, served beside the dashboard and reading its `/api/v1`.

## Theme

`src/vendor/kaas/` is copied from kaas.team (commit d236835) and never edited here:

- `base.css`: the tokens (`--page`, `--surface`, `--ink`, `--muted`, `--line`, `--pass`, `--fail`, `--wait`) and the Geist type.
- `ui/`: Bar, Chip, Icon, Log, Sidebar and Swap. The kaas.team Chart, Kpi, Screen and Window components drive its marketing demos, so they stay there; build app versions on the same tokens in `src/components/`.

To refresh, copy the same files again from kaas.team and note the new commit here. Do not fork the tokens: a new colour or size belongs in kaas.team first.

## Pages

Each folder in `src/pages/` is one nav item. Ticket A17 builds the shell and nav discovery; each B ticket owns its page folder.
