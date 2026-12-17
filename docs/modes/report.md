# Report export

`kaas-qa report` copies a run into the tools a customer already uses.

```
kaas-qa report [--run <id>] [--allure <dir>] [--otel <endpoint>]
```

The newest run is used unless `--run` names one.

## Allure

`--allure <dir>` writes one `<uuid>-result.json` per test case. The status maps as passed to passed, failed to failed, error to broken, skipped to skipped, and queued or running to unknown. Each evidence step becomes an Allure step, with its screenshot attached. The trace and video attach to the test. Step text passes through `src/redact`. Only files inside the project are copied. Point `allure generate` at the folder.

## OpenTelemetry

`--otel <endpoint>` posts one span per test case to `<endpoint>/v1/traces` as OTLP over HTTP with JSON. All spans of a run share one trace id. Attributes are `kaas.run.id`, `kaas.test.id`, `kaas.test.status`, `kaas.cache_hit` and `kaas.steps`. A failed or errored case has span status ERROR. Prompts, URLs and step text are not sent.

## MCP

The `report` tool writes Allure files to `.kaas-qa/report/<run>/allure`. It takes no path or endpoint, so a remote client cannot write elsewhere or send data out. Use the CLI for OTLP.
