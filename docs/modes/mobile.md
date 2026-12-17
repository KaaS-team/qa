# Mobile mode

`kaas-qa mobile` runs the same `*.qa.md` tests as web on an Android or iOS device. The agent loop is the web one. Only the driver differs: it talks to the mobile-mcp server over stdio.

## Setup

Install mobile-mcp (`npm install -g @mobilenext/mobile-mcp`) or set `KAAS_QA_MOBILE_MCP_BIN` to its path. Start an emulator, simulator or plug in a device, and find its id with mobile-mcp's device list.

## Run

    kaas-qa mobile qa/ --device emulator-5554 --app build/app.apk --app-id com.example.app

- `--device` is required. `--app` installs the build first. `--app-id` launches it first.
- `--cache live|replay|strict` works as for `run`.
- The MCP tool `mobile` takes the same inputs.

## What it writes

- A run.v1 record with `mode: mobile`, under `.kaas-qa/runs/`.
- Per-step evidence with a screenshot and a text outline of the screen.
- One finding.v1 per test that did not pass, with the kind `test-failed`.

## How steps map

| Action | On the device |
| --- | --- |
| `click`, `check`, `uncheck` | tap the centre of the element |
| `fill` | tap, then type |
| `press` | Enter submits, other keys are device buttons such as BACK or HOME |
| `goto` | a URL or deep link opens, anything else is an app id to launch |
| `expect_visible`, `expect_text` | read from the current screen |
| `select`, `expect_url` | not supported, the model is told and picks another action |

## Limits

- Secure text fields are never read back, so a typed password is not in the snapshot or the outline. The screenshot shows what the OS shows, which is bullets.
- mobile-mcp cannot say which app is in front, so the origin check for typing secrets cannot run. Use test data only for apps you install yourself.
- Recordings replay by role and name, or by accessibility id when the app has one. They do not compile to Playwright specs.

## Compile to Maestro

`kaas-qa mobile-compile` turns a recorded mobile run into a Maestro flow at `.maestro/<test>.yaml`. CI replays it with `maestro test` and makes no model call. The MCP tool `mobile-compile` does the same.
