# Observability: Langfuse tracing

Every model call can be traced in Langfuse. Add this to `kaas-qa.config.json`:

```json
{
  "observe": {
    "langfuse": {
      "host": "https://cloud.langfuse.com",
      "publicKeyFile": ".secrets/langfuse-public",
      "secretKeyFile": ".secrets/langfuse-secret"
    }
  }
}
```

Key files are read from disk, never from env vars. Relative paths resolve from the working folder. If any of the three fields is missing or a key file is unreadable, tracing is off.

## What is sent

One OTLP/HTTP JSON span per model call, POSTed to `<host>/api/public/otel/v1/traces` with Basic auth. Attributes: `kaas.run_id`, `kaas.test_id`, `kaas.step`, `gen_ai.request.model`, `kaas.latency_ms`, and `gen_ai.usage.input_tokens` and `gen_ai.usage.output_tokens` when the model reports them. The prompt and the reply go through `src/redact` first, so card numbers, emails and configured patterns never leave the machine.

## Trace id

The trace id is the first 32 hex characters of the SHA-256 of the run id, because Langfuse needs 32 hex. It is written to `run.v1.trace_id`. The readable run id is on every span as `kaas.run_id`.

## Failure

An unreachable host, a bad status or a timeout (3 seconds) is recorded and ignored. A run never fails because of tracing.
