# Security review of new surfaces

Scope: secrets in evidence and findings, and SSRF in the API, load and scan modes. Guarded by `test/security-review.test.ts`.

## Fixed here (src/redact)

- Tokens with a known shape (JWT, AWS access keys, GitHub tokens, Slack tokens, `sk_`/`pk_` keys, PEM private keys) are scrubbed from any text, whatever key holds them.
- Credentials in URLs (`https://user:pass@host`) and secret-looking `name=value` or `"name": "value"` pairs in logs and query strings are scrubbed.
- Key matching now ignores case, `-` and `_` and catches compound names such as `X-Auth-Token`, `accessToken` and `csrfToken`. Before, only an exact list matched.
- HAR header pairs (`{ name, value }`) are scrubbed by the header name.

The cost is some over-redaction: any key containing "token", "secret" or "password" loses its value.

## SSRF

- Scan (`src/security`): allowlist by origin, http and https only. Userinfo tricks and look-alike hosts are refused. Fails closed with no config.
- Load (`src/load`): host must be the base URL's host or in `allowHosts`. Same refusals, fails closed. Tested.

## Open findings in paths this ticket does not own

1. `src/api/fuzz.ts` accepts any http(s) `--base-url` and spec URL with no allowlist, so a caller of the MCP tool can point schemathesis at internal addresses such as `169.254.169.254`. Fix: reuse the allowlist check from `src/load/config.ts`.
2. Allowlists match by name only. A listed host that resolves to a private or metadata address is not blocked. Fix: resolve and refuse loopback, link-local and private ranges unless the entry says so.
3. `writeFindings` in `src/modes/findings.ts` scrubs only `title` and `detail`. `location.url` and `fingerprint` are stored raw, so a URL with a token in its query string reaches disk. Fix: scrub `location.url`.
