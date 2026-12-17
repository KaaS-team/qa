# Notify: Slack and Teams

`kaas-qa notify --digest <run.json>` posts a digest of a run. `kaas-qa notify --finding <id>` posts one finding.

Config in `kaas-qa.config.json`:

```json
{ "notify": { "kind": "slack", "webhook_file": "secrets/slack-hook.txt", "run_url": "https://qa.example.com/runs/{run}" } }
```

- `kind` is `slack` (default) or `teams`.
- `webhook_file` holds the incoming webhook URL. The URL is never printed, logged or stored.
- `run_url` is the link in the message, with `{run}` replaced by the run id. Without it the message names the run.

The digest has counts by severity, the five worst open findings and the run link. Messages hold severity, mode and title only. Model, tokens and cost never appear. The MCP tool `notify` takes `run_id` or `finding_id`.
