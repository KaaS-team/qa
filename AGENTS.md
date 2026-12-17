# kaas-qa

Agentic QA: plain-English tests compiled to plain Playwright specs in the customer's repo, a replay cache so CI makes no model calls, evidence bundles, diff-scoped PR verdicts, MCP and enterprise controls.

## Stack

TypeScript run directly by Node 22.18+ (type stripping, ESM, `.ts` import paths), npm. Dependencies: `@playwright/test`, `ajv`. Dev: `typescript`, `@types/node`. Tests: `node:test`. CLI parsing: `node:util` `parseArgs`. Vet any new dependency with `/eng-add-dependency` first.

## Commands

- `npm run check`: the gate. Typecheck, generated contracts current, all tests, prose check, repo.json and CI shape (`scripts/kaas/check-repo.py`). CI runs it.
- `npm test`: tests only. `node --test test/<file>.test.ts` for one file.
- `npm run contracts`: regenerate `src/contracts/*.v1.ts` from `schemas/`.
- `npm run build`: emit `dist/` for the `kaas-qa` bin.

## Boundaries

- `schemas/` is the contract. Change it additively only, with a fixture. Never hand-edit `src/contracts/*.v1.ts`.
- A command is one file in `src/cli/commands/`, a tool is one file in `src/mcp/tools/`. See `docs/cloud/README.md` for folder ownership.
- Model access: the runner drives a model only through the `ModelClient` interface in `src/runner/model.ts`. Implementations are `claude -p` under the local Claude Code login and customer-provided credentials named in config. Never read or set `ANTHROPIC_*` env vars in code or tests. Tests use the recorded fake in `test/fakes/recorded-model.ts`.
- The main check runs without browsers. A check that needs Chromium goes in a separate CI job.
- Secrets never land in evidence: `src/redact` scrubs before storage, `knowledge.v1` holds secret refs only.

## Tests

| Test | Guards |
| --- | --- |
| `test/contracts.test.ts` | each schema has valid and invalid fixtures that behave, generated types are current |
| `test/parity.test.ts` | every CLI command has an MCP tool or an `mcpExempt` reason |
| `test/cli.test.ts` | dispatch, help, unknown command, stub exit code |
| `test/no-stubs.test.ts` | no CLI command or MCP tool calls `notImplemented` |
| `test/commands.test.ts` | `init`, `compile`, `heal`, `verdict` and the MCP `run`, `compile`, `heal`, `verdict` tools |
| `test/parity.test.ts` | README tables list exactly the commands and tools that exist |
| `test/model.test.ts` | no `ANTHROPIC_*` in src, test, scripts or CI; the recorded fake fails closed |
