# Hurl mode

`kaas-qa hurl <file|dir>... --url <base>` turns plain-English API flows into [Hurl](https://hurl.dev) tests and runs them.

## Write a flow

Create `qa/orders.api.md`:

```md
# Orders
Log in as the test user, create an order for one widget, then fetch it and check the total.
Calling the orders endpoint without a token must be refused with 401.
```

## What happens

1. The model writes `.kaas-qa/api/<run>/orders.hurl`. It uses `{{base_url}}` for the host and `{{token}}` style variables for secrets.
2. `hurl --test --report-json` runs it. `hurl` is a separate binary: install it from https://hurl.dev or set `KAAS_QA_HURL_BIN`.
3. Each failed assert becomes a `finding.v1` (mode `api`), a 5xx is `server-error`, a hurl crash is `run-error`. See them with `kaas-qa findings --mode api`.
4. Each request is exported to `orders.curl.sh`, one cURL line per step. Authorization and cookie headers, bearer tokens, and secret-named JSON fields are masked.

## Negative cases

A case that expects a refusal is written as `HTTP 401` in Hurl. When the API answers 401 the assert passes, so the flow passes. If it answers 200 instead, that is the failure.

## Flags

- `--url <base>`: required. Passed to Hurl as `base_url`.
- `--compile-only`: write the `.hurl` and cURL files, do not run `hurl`.
- `--run-id <id>`: name the run folder. Default `hurl-<time>`.

Exit code is 0 when every flow passes, 1 when a flow fails, 2 on a usage or setup error.
