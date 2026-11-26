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
