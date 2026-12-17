# Testing modes

Every mode writes `finding.v1` records. `kaas-qa findings` lists them, worst first.

| Mode | Command and tool | Page |
| --- | --- | --- |
| CI | `ci` | `ci.md` |
| Nightly plan | `nightly` | `nightly.md` |
| Report export | `report` | `report.md` |
| Notifications | `notify` | `notify.md` |
| Issue sync | `sync` | `sync.md` |
| Load | `load` | `load.md` |
| API fuzz | `fuzz` | `fuzz.md` |
| Hurl API tests | `hurl` | `hurl.md` |
| Security smoke | `security` | `security.md` |
| LLM evals | `llm-eval` | `llm-eval.md` |
| Voice agents | `voice` | `voice.md` |
| Mobile | `mobile`, `mobile-compile` | `mobile.md` |
| Visual and coverage | `coverage` | `visual.md` |
| Models | none | `models.md` |
| Observability | none | `observability.md` |

## External tools

k6, Hurl, Schemathesis, ZAP, promptfoo, Maestro, odiff and mobile-mcp run as unmodified binaries. A mode finds its tool on `PATH`, or at the path in `KAAS_QA_<NAME>_BIN`, for example `KAAS_QA_K6_BIN=/opt/k6/k6`. A missing tool fails the mode with the install hint.

## Image

The runner image bundles these tools. See `docs/self-host.md`.
