# Tunnel, private runners and PII redaction

## Tunnel

The tunnel lets a runner reach an app on your machine. The tunnel client dials out, so you open no inbound port.

Host a relay anywhere both sides can reach:

```
KAAS_TUNNEL_TOKEN=change-me kaas-qa tunnel --serve-relay 8080
```

Expose your app on port 3000:

```
KAAS_TUNNEL_TOKEN=change-me kaas-qa tunnel --port 3000 --relay wss://relay.example.com
```

It prints `tunnel up: <url>`. A runner sends requests to that URL with the header `Authorization: Bearer <token>`. The client only ever dials `127.0.0.1` on the port you gave. Put the relay behind TLS. Absolute paths in the app, such as `/assets/app.js`, do not carry the tunnel prefix, so prefer an app that uses relative URLs.

## Private runner

`kaas-qa runner` runs a job inside your CI or network. It opens no listener. It posts only the redacted result to `--results-url`.

A job is a small JSON file. `args` are the command's own arguments, as you would type them after `kaas-qa <command>`:

```
{ "id": "pr-482", "command": "run", "args": ["qa", "--url", "http://localhost:3000"] }
```

Allowed commands: run, compile, explore, heal, verdict, coverage.

### GitHub Actions

```yaml
jobs:
  qa:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm ci
      - run: npx kaas-qa runner --job job.json --results-url https://results.example.com/jobs
        env:
          KAAS_RUNNER_TOKEN: ${{ secrets.KAAS_RUNNER_TOKEN }}
```

### Kubernetes

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: kaas-qa-runner
spec:
  replicas: 1
  selector:
    matchLabels: { app: kaas-qa-runner }
  template:
    metadata:
      labels: { app: kaas-qa-runner }
    spec:
      containers:
        - name: runner
          image: registry.example.com/kaas-qa:latest
          args: ["runner", "--poll-url", "https://control.example.com/jobs/next", "--results-url", "https://control.example.com/jobs/result"]
          env:
            - name: KAAS_RUNNER_TOKEN
              valueFrom:
                secretKeyRef: { name: kaas-qa, key: token }
```

Only outbound HTTPS is needed. The control and results URLs must use https. Plain http is allowed for localhost only.

## PII redaction

The runner scrubs everything it writes as evidence with the redact rules. Step text, console messages, request URLs and DOM snapshots are scrubbed as text before they are stored. The trace goes through `writeEvidenceFile` in `src/redact`, which scrubs by file type:

- JSON, HAR: values under sensitive keys are replaced, and every string is scanned.
- Trace event files (`.trace`, `.network`, `.ndjson`): scrubbed line by line.
- Text, HTML, logs: scanned as text.
- Zip traces and unknown types are refused. Unpack traces first.

Detected by default: card numbers (13 to 19 digits that pass the Luhn check), emails, US SSNs and bearer tokens. Screenshots are masked at capture: `maskScreenshotOptions` masks the selectors and draws boxes over detected text.

Add your own rules with `loadRules`:

```
{
  "selectors": [".account-number"],
  "keys": ["employee_id"],
  "patterns": [{ "name": "emp", "regex": "EMP-\\d+" }],
  "email": true,
  "card": true
}
```
