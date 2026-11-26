# Cloud session rules

Touch only what your brief owns. Ownership by ticket: Q1 `src/runner`, `src/cli/commands/{init,compile,run}.ts`; Q2 `src/replay`, `src/evidence`; Q3 `src/explore`; Q4 `src/heal`; Q5 `src/pr`; Q6 `src/integrations`; Q7 `src/auth-data`; Q8 `src/tunnel`, `src/redact`; Q9 `src/mcp`; Q10 `src/coverage`; Q12 `src/dashboard`; Q13 `packs/`; E4 `src/ee`. Each ticket also owns the command and tool files named after its feature.

Registry pattern: a CLI command is one file in `src/cli/commands/<name>.ts` that default-exports `defineCommand({...})`. An MCP tool is one file in `src/mcp/tools/<name>.ts` that default-exports `defineTool({...})`. The name must match the file name. Never edit `registry.ts` to add one.

Parity: `test/parity.test.ts` fails when a command has no tool of the same name and no `mcpExempt` reason.

Schemas are the contract. `schemas/*.json` drive the types in `src/contracts/` (run `npm run contracts`). Change them only additively: new optional fields or new enum values, never a rename or removal. Add a `valid-` or `invalid-` fixture under `schemas/fixtures/<name>/` with every change.

Models go through `ModelClient` in `src/runner/model.ts`. Tests use `test/fakes/recorded-model.ts`.

Run `npm run check` before you push. It must pass with zero failures.
