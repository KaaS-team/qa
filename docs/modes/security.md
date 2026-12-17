# Security smoke test

`kaas-qa security --target <url>` runs the ZAP baseline scan against your site and writes what it finds. It is a security smoke test, not a penetration test. It reads pages and responses the way a browser would and flags common gaps, such as missing security headers or cookies without flags. It never sends attack traffic, and a clean result does not mean the site is secure.

## Allowlist

Scans only run against targets you list in `kaas-qa.config.json`:

```json
{ "security": { "allowed_targets": ["https://staging.example.com"] } }
```

An entry is an origin (scheme, host and port). A target that is not listed is refused before anything runs. Scan only sites you own or have permission to test.

## Tool

The scan uses `zap-baseline.py` from your PATH, or the path in `KAAS_QA_ZAP_BIN`. If neither exists, it runs the `ghcr.io/zaproxy/zaproxy:stable` container through Docker.

## Findings

Each ZAP alert becomes one finding with `mode: security` and `kind: zap-alert`. Severity follows ZAP risk: High is critical, Medium is major, Low is minor, Informational is info. The same alert on the same site keeps its fingerprint across runs. The raw report is stored under `.kaas-qa/security/<run>/zap-report.json` with secrets scrubbed. List results with `kaas-qa findings --mode security`.

Agents can call the `security` MCP tool, which needs write scope.
