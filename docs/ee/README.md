# Enterprise controls (E4)

`src/ee` is the TypeScript port of the shared ee contract in `KaaS-team/factory` (`ee/contract`). The conformance fixture is at `test/fixtures/ee/conformance.json` and `test/ee-conformance.test.ts` runs every case against this code.

## Turn it on

The npm package does not include `src/ee`. Use a source checkout or an image built from this repository. With the config file present, the npm package refuses to start.

Write `.kaas-qa/ee/config.json` in the workspace. Without it, the dashboard and MCP server stay the local, single-user ones.

```json
{
  "org": "acme",
  "team": "payments",
  "repo": "acme/app",
  "groups": { "qa-admins": { "roles": [{ "role": "admin", "scope": { "kind": "org", "id": "acme" } }] } },
  "scim": { "tokenSha256": "<sha256 hex of the provisioning token>" },
  "oidc": { "issuer": "https://idp.example", "clientId": "kaas-qa", "clientSecretEnv": "KAAS_QA_OIDC_SECRET", "redirectUri": "https://qa.example/auth/callback" },
  "saml": { "idpEntityId": "https://idp.example/saml", "idpCertificateFiles": ["idp.pem"], "spEntityId": "https://qa.example/saml", "acsUrl": "https://qa.example/auth/saml/acs", "ssoUrl": "https://idp.example/sso" },
  "policy": ["policy-org.json"],
  "runReserveUsd": 0.01,
  "otlp": { "endpoint": "https://collector.example:4318" }
}
```

Policy layers are JSON in the `PolicyFile` shape, org first. Their budgets become the caps. There is no TOML reader yet.

## What it does

- **Sign-in.** `/auth/login` starts OIDC (authorization code with PKCE, ID token checked against the issuer's JWKS) or SAML. `/auth/callback` and `/auth/saml/acs` finish it and set an HttpOnly session cookie. Only users the IdP provisioned through SCIM can sign in.
- **SCIM 2.0.** `/scim/v2/Users` and `/scim/v2/Groups` create, read, replace, patch and delete. IdP groups map to roles through `groups`. `DELETE` or `active: false` deprovisions: tokens and sessions issued before stop working, and the user is never reactivated (provision a new one).
- **Authorization.** The RBAC authorizer answers each request from the route table in `src/ee/routes.ts`. A route in no table needs `settings.write`.
- **Audit.** `.kaas-qa/ee/audit.jsonl` is hash-chained. Every denial is recorded, as are allowed writes and admin reads. `GET /admin/audit/export` (needs `audit.export`) and the interval exporter send it as OTLP/HTTP JSON to `<endpoint>/v1/logs`.
- **Budget.** A run-starting call reserves `runReserveUsd` against the org, team, factory, bot and action keys, and is refused with `budget.exceeded` once a cap is spent. Spend is kept in `.kaas-qa/ee/budget.json`.
- **MCP.** With the guard on, every HTTP path needs a token for a provisioned principal, each tool is authorized by role, and the OAuth routes are off. Stdio stays local and trusted.
