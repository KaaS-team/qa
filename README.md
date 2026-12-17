# KaaS QA

Write tests in plain English. KaaS QA runs them in a real browser, records what worked, and compiles each passing run into a plain Playwright spec that lives in your repo. CI replays the cache and makes no model calls. Every run keeps an evidence bundle with secrets scrubbed, and a pull request gets a verdict for the flows its diff reaches.

Built by KaaS, [kaas.team](https://kaas.team).

## What it does

- **Plain-English tests.** A `*.qa.md` file holds steps and expectations. The runner drives Chromium through them.
- **Plain Playwright output.** `compile` turns a recorded passing run into a normal `@playwright/test` spec you own.
- **Replay cache.** A recorded run replays without a model, so CI stays fast and deterministic.
- **Evidence bundles.** Each case keeps screenshots, console errors and failing requests. Secrets are redacted before storage.
- **PR verdicts.** `pr` checks the flows a diff reaches against a preview URL and posts the result as a check.
- **MCP tools.** Agents start runs, read evidence and manage cases through the same data as the CLI.
- **Dashboard and self-host.** A local dashboard, a container image and a Helm chart, with optional enterprise controls.

## Install

Requires Node 22.18 or later.

Install it with `npm install --save-dev @kaas-team/qa`, or run it from source. The npm package does not include the enterprise controls:

```
git clone https://github.com/KaaS-team/qa.git
cd qa
npm ci
alias kaas-qa="node $PWD/src/cli/bin.ts"
kaas-qa --help
```

Node runs the TypeScript sources directly, so no build step is needed.

## Quick start

Write a test, for example `qa/contact.qa.md`:

```markdown
---
id: contact-form
flow: contact
tags: smoke
---
# A visitor can send a message

## Steps

1. Open the home page
2. Go to the contact page
3. Enter "Ada" as the name
4. Send the message

## Expectations

- A thank you message greets Ada
```

Run it against your app and compile the passing run to a Playwright spec:

```
kaas-qa run qa --url http://localhost:3000 --compile
```

`run` finds every `*.qa.md` under the paths you give, prints one line per case and exits non-zero when any case fails. A failed case is retried once. A case that fails and then passes on retry counts as a flip, and after three flips it is quarantined as flaky: it still runs, but its failure no longer fails the run until it passes on the first try ten runs in a row. With `--compile` (or `--out <dir>`) it writes specs, by default to `qa/specs`. To compile later from recorded runs:

```
kaas-qa compile qa
```

A step can use test data as `{{data.set.key}}`, read from the nearest `data.json` above the test (else `qa/data.json`). `--env <name>` applies that environment's overrides. A step written as `Open the latest email to <who> and click the <word> link` makes no model call: it reads the `inbox` in `kaas-qa.config.json`, or the Mailpit at `KAAS_QA_MAILPIT_URL`. Compiled specs read Mailpit only. An HTTP inbox may name an access key in `header_ref`: the variable must start with `KAAS_QA_INBOX_`, and the key is sent only when the inbox URL is on the origin in `KAAS_QA_INBOX_ORIGIN`, which whoever runs the tests sets outside the repo. A run types a secret data value (a key the redact rules name, such as `password`) only with a fill, in a step that names it, on a page of the `--url` origin, and only into a password input or an input whose `autocomplete` is `current-password`, `new-password` or `one-time-code`. A secret meant for any other field, such as a token in a plain text box, fails the step. Compiled specs hold a secret to the same limits: they type it only on a page of the Playwright `baseURL` origin, and only into a password or one-time-code input.

By default the runner drives the model through `claude -p` under your local Claude Code login. To use your own credentials instead, name them in `kaas-qa.config.json` under `model`, with the key in a file referenced by `apiKeyFile`. See `docs/self-host.md`.

To look around without an app of your own, serve the dashboard over a sample workspace:

```
kaas-qa dashboard --demo ./kaas-qa-demo
```

## Commands

| Command | What it does |
| --- | --- |
| `run` | Run tests against a target URL, live or from the replay cache. |
| `compile` | Compile recorded runs into plain Playwright specs. |
| `explore` | Crawl the app and write its knowledge graph and draft tests. |
| `coverage` | Visual diff, API tests from OpenAPI, and the persona matrix. |
| `pr` | Verdict for the flows a pull request reaches, posted to GitHub or GitLab. |
| `file-bug` | File a bug to Jira or Linear from a JSON input file, skipping duplicates. |
| `dashboard` | Serve the local dashboard for runs, cases, issues and evidence. |
| `mcp` | Serve the tools over MCP, or write an MCP client config. |
| `runner` | Run jobs inside your own CI or network and send only results out. |
| `tunnel` | Expose a local app to a runner through an outbound relay connection. |
| `init` | Add config, a first test and industry packs to a repo. |
| `heal` | List the locator heals a run proposed, and apply the ones you accept. |
| `verdict` | Compute the PR verdict for a diff without posting it. |
| `schedule` | Run stored schedules: `tick` from cron, `watch` every minute, or `list`. |
| `github` | Post a stored run to a pull request as one comment, edited in place on later runs. |
| `findings` | List the problems every testing mode found, worst first. |
| `ci` | In GitHub Actions, run the pull request verdict or the due schedules, and post the result. |
| `nightly` | Run the nightly plan and write a digest of new findings. |
| `report` | Export a run to Allure result files and OpenTelemetry spans. |
| `notify` | Post a findings digest or alert to Slack or Teams. |
| `sync` | Turn findings into issues and sync them with Jira or Linear, both ways. |
| `load` | Load test an OpenAPI spec or a flow with k6 and report broken thresholds. |
| `fuzz` | Fuzz an API from its OpenAPI document with Schemathesis. |
| `hurl` | Compile plain-English API flows to Hurl, run them and write findings. |
| `security` | Passive ZAP baseline scan of an allowlisted target. Not a pentest. |
| `llm-eval` | Run promptfoo evals (hallucination, jailbreak, PII leak) against an AI endpoint. |
| `voice` | Experimental. Run a scripted caller against a voice agent and judge each goal. |
| `mobile` | Run tests on an Android or iOS device through mobile-mcp. |
| `mobile-compile` | Compile a recorded mobile run to a Maestro flow. |

`kaas-qa --help` lists the commands. Each testing mode has a page under `docs/modes/`, listed in `docs/modes/README.md`.

## MCP tools

Add KaaS QA to an MCP client:

```
kaas-qa mcp configure --client claude-code
```

This writes `.mcp.json` in the current folder. `--client` also takes `codex` and `cursor`. The written config starts the server with `npx kaas-qa mcp`, which needs the released package. To run from source instead, point your client at `node <path to qa>/src/cli/bin.ts mcp` instead.

To serve directly, use `kaas-qa mcp` for stdio, or `kaas-qa mcp --http <port>` for HTTP with OAuth. Over stdio, `--scope read` exposes only the read tools. Over HTTP, `--scope` is ignored: each connection gets the scopes its OAuth token grants, or, with enterprise controls on, the tools its role allows.

| Area | Tools |
| --- | --- |
| Runs | `run`, `runs-start`, `runs-get`, `runs-list`, `runs-rerun`, `runs-cancel` |
| Cases | `cases-list`, `cases-get`, `labels-list`, `labels-add` |
| Issues | `issues-list`, `issues-get`, `issues-create`, `issues-update` |
| Specs | `compile`, `heal` |
| Evidence and knowledge | `evidence-get`, `knowledge-get`, `explore` |
| Plans and rules | `plans-list`, `plans-get`, `plans-set`, `rules-list`, `rules-set` |
| Pull requests and bugs | `pr`, `verdict`, `file-bug`, `coverage` |
| Findings | `findings`, `sync` |
| Testing modes | `load`, `fuzz`, `hurl`, `security`, `llm-eval`, `voice`, `mobile`, `mobile-compile` |
| Schedules and reports | `nightly`, `report`, `notify` |

`run` waits for the result. `runs-start` returns at once.

## Self-host and Helm

The `Dockerfile` builds an image that serves the dashboard on port 4410 and can run private runners. The Helm chart in `deploy/helm/kaas-qa` deploys the dashboard, a config map and optional private runners:

```
helm install qa deploy/helm/kaas-qa \
  --set image.repository=registry.example.com/kaas-qa \
  --set image.tag=1.0.0 \
  --set credentials.existingSecret=kaas-model-credentials
```

The chart never creates a Secret or holds a credential. See `docs/self-host.md` for the image, chart values and private runners, and `docs/private-runner.md` for how jobs and results flow.

## Develop

```
npm ci
npm run check
```

`npm run check` is the gate: typecheck, generated contracts, tests, prose and repo shape. See `AGENTS.md` for the repo rules.

## License

The engine is Apache-2.0. See `LICENSE` and `THIRD_PARTY_NOTICES.md`.

These folders are proprietary and are not covered by Apache-2.0. Each one has its own `LICENSE`:

- `web/`: the web app, its UI and its theme
- `src/ee/`: enterprise controls
- `docs/service/`: the service playbook
