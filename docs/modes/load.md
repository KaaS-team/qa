# Load mode

`kaas-qa load` writes a k6 script, runs the unmodified `k6` binary, and turns broken thresholds into findings with `mode: load`.

```
kaas-qa load --spec openapi.json
kaas-qa load --flow packs/saas/tests/login-wrong-password.qa.md --duration 30 --vus 5
```

## What it sends

- `--spec` loads every `GET` operation of an OpenAPI 3 JSON document. Nothing with a body is sent, so a load run never changes data.
- `--flow` loads every `/path` named in the Steps section of a `*.qa.md` test, or `/` when it names none.
- The script ramps up for 20 percent of the duration, holds, and ramps down for 20 percent.
- Thresholds are `p(95)<p95Ms` on `http_req_duration` and `rate<errorRate` on `http_req_failed`.

## Config

Under `load` in `kaas-qa.config.json`:

| Key | Default | Meaning |
| --- | --- | --- |
| `baseUrl` | none | The system under test. Its host is always allowed. |
| `allowHosts` | `[]` | Other hosts (or `host:port`) a run may hit. |
| `p95Ms` | 800 | Latency limit for the 95th percentile. |
| `errorRate` | 0.01 | Largest share of failed requests. |
| `vus` | 10 | Peak virtual users. |
| `durationSeconds` | 60 | Total run time. |

## Safety

A target whose host is neither the configured `baseUrl` host nor in `allowHosts` is refused before any file is written or k6 starts. With no `baseUrl` and no allowlist, every target is refused.

## Output

Findings go to `.kaas-qa/findings/<run>/`. The script and k6 summary are kept in `.kaas-qa/load/<run>/`. Exit code is 0 when all thresholds hold, 1 when one broke or the run failed.

k6 is not bundled. Install it or set `KAAS_QA_K6_BIN`. The workflow `.github/workflows/load.yml` runs a 30 second smoke load against `packs/saas` on pull requests that touch load code or the pack.
