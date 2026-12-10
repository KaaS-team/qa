# Changelog

## 0.1.1

- The npm package no longer includes the enterprise controls. With `.kaas-qa/ee/config.json` present, its dashboard and MCP HTTP server refuse to start instead of serving without sign-in.

## 0.1.0

- Security: a run only fills data references the current step names, types secrets only on the app's origin and only into password or one-time-code inputs, and sends an inbox access key only from a `KAAS_QA_INBOX_` variable to `KAAS_QA_INBOX_ORIGIN`. A compiled spec types a secret only into a password or one-time-code input on the app's origin.
- Wiring: `run` fills `{{data.set.key}}` and performs the email step; evidence records console messages and requests; MCP runs keep their evidence; `pr` and `verdict` read the same files; failure messages are masked; the unreachable comment-mention parser is removed.
- Q6: a monitor plans one tracker issue on its first failed run, a dry run under `.kaas-qa/alerts/` until `kaas-qa schedule tick --file-issues`; `kaas-qa github check` posts a run as a GitHub check run; `kaas-qa run --cache live|replay|strict` and `cache_mode` on the MCP run tool.
- C3: dashboard setup flow (app, environments with data overrides, test logins with two-factor, inbox) that writes `kaas-qa.config.json`; an App map page over the knowledge graph with tested features and gaps; schedules you can create, pause, resume and remove, with the next run.
- E4: enterprise controls in `src/ee` on the shared ee contract: OIDC login with PKCE and JWKS, SAML ACS verification, SCIM 2.0 Users and Groups, an RBAC authorizer, a hash-chained audit log with OTLP/HTTP export, budget caps that refuse a run once spent, and a guard that authenticates every dashboard and MCP HTTP route. Off until `.kaas-qa/ee/config.json` exists.
- Q12: `kaas-qa dashboard`: runs, cases, issues, an evidence viewer, changes tested, coverage-gap todos, schedules and monitors, and admin pages for users, roles and the audit log.
- Q10: coverage modes for visual diff, API tests from OpenAPI, accessibility, performance and the persona matrix.
- Q13: industry packs for ecommerce, SaaS and fintech, each with tests, data, a fixture app and evals.
- Q9: MCP server with runs, cases, issues, evidence, knowledge, rules, plans and labels tools, OAuth over HTTP, `mcp configure`, loop skills and a recorded demo.
