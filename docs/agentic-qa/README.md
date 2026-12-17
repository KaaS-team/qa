# Agentic QA build lanes

Up to twenty cloud sessions build Agentic QA at once, one ticket each. Every ticket is a file in `tickets/` with the paths it owns, what to read first and how it is accepted. `test/lane.test.ts` keeps owned paths disjoint, unless one ticket depends on the other, so lanes never touch the same file.

## The brief

Every lane gets this brief. The ticket id is the only thing that changes.

> You build one ticket of Agentic QA in KaaS-team/qa. Your ticket: `docs/agentic-qa/tickets/<ID>.md`.
>
> 1. `git checkout -b aq/<ID> origin/main`.
> 2. Read `AGENTS.md`, this file and your ticket, then the files under "Read first". Do not explore beyond them and the paths you own.
> 3. Change only paths your ticket owns. Need anything else changed? Stop and say so in the PR body; do not edit it.
> 4. A new command is one file in `src/cli/commands/`, with its MCP tool in `src/mcp/tools/` (or an `mcpExempt` reason). Leave README alone: B16 documents every command.
> 5. External tools (k6, hurl, schemathesis, zap, promptfoo, maestro, odiff, mobile-mcp) run as binaries through `src/modes/tool.ts`. Never add an npm dependency outside `web/`.
> 6. Every problem a mode finds is a `finding.v1`, written with `writeFindings` from `src/modes/`.
> 7. Tests use fakes: the recorded model in `test/fakes/recorded-model.ts`, a fake tool script on PATH, a local HTTP server. No network, no API key, no `ANTHROPIC_*` anywhere.
> 8. For each new assertion, break the code once and see the test fail, then restore it. Name one such proof in the PR body.
> 9. Gate: `python3 scripts/kaas/check-affected.py --run --base origin/main` and `node scripts/check-lane.ts --base origin/main --branch aq/<ID>`. Both pass with zero errors.
> 10. Browsers, emulators, Docker and real tool binaries do not run in this cloud session. Checks that need them go in the workflow your ticket owns, and the PR says which checks ran where.
> 11. Your token cannot push `.github/workflows/`. Commit a workflow your ticket owns at `ci/workflows/<file>` instead; it counts as owned, and the orchestrator moves it into place before merge. Tests read `.github/workflows/<file>` when it exists, else `ci/workflows/<file>`.
> 12. Commit, push `aq/<ID>`, and open a PR titled `[<ID>] <ticket title>` into main with the REST API (`gh api repos/KaaS-team/qa/pulls -f title=... -f head=aq/<ID> -f base=main -f body=...`); GraphQL, and so `gh pr create`, is blocked in the cloud. Do not merge. Never force-push. Merge origin/main only if GitHub reports a conflict.
> 13. Plain English, no em dashes. Never ask a question: decide, and write the decision in the PR body.

## Merging

The orchestrator merges a PR when CI is green and the diff meets the ticket's acceptance. A red PR gets its routine re-run with the last 80 lines of the failing log. After two retries it goes to Param.
