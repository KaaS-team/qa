# Self-host kaas-qa

Run the dashboard and private runners from one container image, on Docker or Kubernetes.

## The image

The `Dockerfile` at the repo root builds in two stages. The first compiles TypeScript on `node:22-bookworm-slim`. The second copies only production dependencies and `dist/`, installs Chromium for Playwright with its system libraries, and drops to the non-root `node` user.

```
docker build -t registry.example.com/kaas-qa:latest .
docker run --rm -p 4410:4410 -v "$PWD:/workspace" registry.example.com/kaas-qa:latest
```

The default command serves the dashboard for `/workspace` on port 4410, bound to `0.0.0.0` inside the container. The healthcheck requests `http://127.0.0.1:4410/` every 30 seconds. Run another command by naming it, for example `docker run ... kaas-qa runner --job job.json --results-url https://results.example.com/jobs`.

The image sets no model credential. Mount your credential as a file and name it in `kaas-qa.config.json` with `apiKeyFile`, as described in the model config.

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

`credentials.existingSecret` is the Secret's name and `credentials.key` is the key inside it. The chart mounts it read-only at `/etc/kaas-qa/credentials/api-key`, which is the `apiKeyFile` path in the default config. To use another provider, change `config.model`.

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

The dashboard has no login. Keep the Service as `ClusterIP` and put your own authenticating ingress in front of it.

## Checks

`test/dockerfile.test.ts` checks the image ends as a non-root user and probes the dashboard port. `test/helm-chart.test.ts` renders the chart with `helm template` when helm is installed. Without helm it checks the chart files as text: balanced template blocks, a kind in every file, and every value a template reads exists in `values.yaml`.
