# Third-party notices

kaas-qa depends on these packages. Each keeps its own licence, shipped in its package under `node_modules/`.

| Package | Version | Licence | Use |
| --- | --- | --- | --- |
| `@playwright/test` | 1.65.0 | Apache-2.0 | runs the compiled specs |
| `ajv` | 8.20.0 | MIT | validates the JSON Schema contracts |
| `typescript` | 5.9.3 | Apache-2.0 | typecheck and build (dev only) |
| `@types/node` | 22.20.5 | MIT | Node types (dev only) |

`src/dashboard/vendor/ui/` is the CSS of `@kaas-team/ui` (github.com/KaaS-team/ui at a34104b, Apache-2.0), copied as is because the package is not published. Each file names its source in its first line.

`scripts/kaas/` is vendored from the KaaS engineering kit and carries no third-party code.

## Ported code

`src/ee/` ports the shared enterprise contract from `github.com/KaaS-team/factory` at c04906f797376179be9081930d33e04ab6535f99, `ee/contract/` only, which that repository licenses under Apache-2.0 (its `ee/` folder outside `ee/contract/` is under a different licence and is not used). Each ported file names its source in its header.

| Ported file | Source | Licence |
| --- | --- | --- |
| `src/ee/contract.ts` | `ee/contract/identity.go`, `authz.go`, `policy.go`, `audit.go`, `budget.go`, `reason.go` | Apache-2.0 |
| `src/ee/authz.ts` | `ee/contract/authz.go`, `reference_test.go` | Apache-2.0 |
| `src/ee/policy.ts` | `ee/contract/policy.go`, `reference_test.go` | Apache-2.0 |
| `src/ee/audit.ts` | `ee/contract/audit.go`, `reference_test.go` | Apache-2.0 |
| `src/ee/budget.ts` | `ee/contract/budget.go`, `reference_test.go` | Apache-2.0 |
| `test/fixtures/ee/conformance.json` | `ee/contract/testdata/conformance.json`, copied byte for byte | Apache-2.0 |
