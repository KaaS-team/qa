# Self-host kaas-qa

Run the dashboard and private runners from one container image, on Docker or Kubernetes.

## The image

For private runners that run every testing mode, use the runner tools image. It holds Node, Playwright Chromium, k6, ZAP baseline, Schemathesis, Hurl, promptfoo, odiff, Maestro and mobile-mcp, each pinned by a version argument in `deploy/images/runner.Dockerfile`. An optional emulator image, `deploy/images/emulator.Dockerfile`, adds Android on KVM. The `images.yml` workflow builds both and runs each tool with `--version`. To run without the image, install the tools yourself or set `KAAS_QA_<NAME>_BIN` (see `docs/modes/README.md`).

The image below is the dashboard and base runner image.

The `Dockerfile` at the repo root builds in two stages. The first compiles TypeScript on `node:22-bookworm-slim`. The second copies only production dependencies and `dist/`, installs Chromium for Playwright with its system libraries, and drops to the non-root `node` user.

```
docker build -t registry.example.com/kaas-qa:latest .
docker run --rm -p 4410:4410 -v "$PWD:/workspace" registry.example.com/kaas-qa:latest
```

The default command serves the dashboard for `/workspace` on port 4410, bound to `0.0.0.0` inside the container. The healthcheck requests `http://127.0.0.1:4410/` every 30 seconds. The entrypoint is `kaas-qa`, so run another command by naming it after the image, for example `docker run ... registry.example.com/kaas-qa:latest runner --job job.json --results-url https://results.example.com/jobs`.

The image sets no model credential. Mount your credential as a file and name it with `apiKeyFile` in `kaas-qa.config.json`. kaas-qa reads that file from its working folder, `/workspace` in the image, and resolves a relative `apiKeyFile` against it.

## The Helm chart

The chart lives in `deploy/helm/kaas-qa`. It creates:

- a Deployment for the dashboard, with a readiness and liveness probe on the dashboard port
- a Service in front of it
- a ConfigMap holding `kaas-qa.config.json`, built from `config` in the values
- optionally a second Deployment for private runners

```
helm install qa deploy/helm/kaas-qa \
  --set image.repository=registry.example.com/kaas-qa \
  --set image.tag=1.0.0 \
  --set credentials.existingSecret=kaas-model-credentials
```

### Model credentials

The chart never creates a Secret and never holds a credential value. Create the Secret yourself, then name it:

```
kubectl create secret generic kaas-model-credentials --from-file=api-key=./key.txt
```

`credentials.existingSecret` is the Secret's name and `credentials.key` is the key inside it. The chart mounts it read-only at `/etc/kaas-qa/credentials/api-key`, which is the `apiKeyFile` path in the default config.

The chart mounts the ConfigMap at `/etc/kaas-qa/kaas-qa.config.json`, but kaas-qa reads `kaas-qa.config.json` only from its working folder, `/workspace`. The mounted file is not read yet, so changing `config` in the values has no effect on its own. Until that changes, put `kaas-qa.config.json` in the workspace volume, with `model` set to the provider you want and `apiKeyFile` set to `/etc/kaas-qa/credentials/api-key`. Without it, the runner uses the default `claude -p` client, which the image does not include.

### Private runners

A private runner runs jobs inside your network. It opens no listener and needs only outbound HTTPS.

```
helm upgrade --install qa deploy/helm/kaas-qa \
  --set runner.enabled=true \
  --set runner.pollUrl=https://control.example.com/jobs/next \
  --set runner.resultsUrl=https://control.example.com/jobs/result \
  --set runner.tokenSecret=kaas-runner-token
```

`runner.tokenSecret` names an existing Secret with the runner token under `runner.tokenKey` (default `token`). Use `runner.nodeSelector` and `runner.tolerations` to place runners on nodes inside the network. See `docs/private-runner.md` for how jobs and results work.

### Workspace and security

`workspace.existingClaim` names a PersistentVolumeClaim for `/workspace`. Without it the chart uses an `emptyDir`, so run history is lost when the pod restarts. Pods run as user 1000 with `runAsNonRoot`, no privilege escalation and all capabilities dropped.

Without enterprise controls the dashboard has no login. Keep the Service as `ClusterIP` and put your own authenticating ingress in front of it, or turn on sign-in with `.kaas-qa/ee/config.json` in the workspace (see `docs/ee/README.md`).

## Checks

`test/dockerfile.test.ts` checks the image ends as a non-root user and probes the dashboard port. `test/helm-chart.test.ts` renders the chart with `helm template` when helm is installed. Without helm it checks the chart files as text: balanced template blocks, a kind in every file, and every value a template reads exists in `values.yaml`.
