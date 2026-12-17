# fuzz: API fuzzing from OpenAPI

`kaas-qa fuzz --spec openapi.json --base-url http://localhost:3000` runs [Schemathesis](https://schemathesis.readthedocs.io) (`st run`) against your API and writes one finding per failed check. Schemathesis runs as a binary, found on PATH or through `KAAS_QA_SCHEMATHESIS_BIN`. Install it with `pipx install schemathesis`.

## Findings

Each finding has `mode: api` and one of these kinds. The fingerprint is `api:<METHOD> <path>:<check>`, so a repeat run updates the same problem.

| Kind | Schemathesis check | Severity |
| --- | --- | --- |
| `server-error` | `not_a_server_error` | major |
| `schema-mismatch` | `response_schema_conformance` | major |
| `status-code` | `status_code_conformance` | minor |
| `response-time` | `max_response_time` | minor |

Any other failed check is stored as `api-check`, minor. List them with `kaas-qa findings --mode api`.

## Auth

Name a file in `kaas-qa.config.json`:

```json
{ "fuzz": { "auth_headers_file": ".secrets/api-headers.json" } }
```

The file is a JSON object such as `{ "Authorization": "Bearer ..." }`. Keep it out of git. The values go to `st` in a private temporary config file, never on the command line, and are scrubbed from finding text.

## Options and exit codes

`--run <id>` names the run, `--max-examples <n>` caps examples per operation, `--json` prints the findings. Exit 0 is clean, 1 means findings, 2 is a usage or tool error. The MCP tool `fuzz` takes `spec` (a file inside the project or a URL), `base_url`, `run_id` and `max_examples`.

## CI

`.github/workflows/fuzz.yml` installs Schemathesis, starts the `packs/saas` fixture and fuzzes a small OpenAPI description of its routes. It runs only when `src/api/`, `packs/saas/` or the workflow change.
