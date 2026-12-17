# Models

The runner reaches a model only through the `ModelClient` interface. Set the provider in `kaas-qa.config.json` under `model`.

| Provider | What it is |
| --- | --- |
| `claude-cli` | `claude -p` under your local Claude Code login. The default. |
| `claude-api` | The Claude API, with `model` and `apiKeyFile`. We recommend `claude-haiku-5-5`. |
| `gateway` | Any OpenAI-compatible endpoint (LiteLLM, OpenRouter). |

Keys come from a file named by `apiKeyFile`, never from an environment variable.

## Gateway

```json
{
  "model": {
    "provider": "gateway",
    "baseUrl": "https://openrouter.ai/api/v1",
    "model": "anthropic/claude-haiku-5-5",
    "apiKeyFile": ".secrets/openrouter.key",
    "routes": { "plan": "anthropic/claude-sonnet-5-5", "judge": "anthropic/claude-sonnet-5-5" },
    "prices": {
      "anthropic/claude-haiku-5-5": { "inputPerMTok": 1, "outputPerMTok": 5 },
      "anthropic/claude-sonnet-5-5": { "inputPerMTok": 3, "outputPerMTok": 15 }
    },
    "budgetUsd": 20
  }
}
```

Replace the prices with your own. The ones above are examples.

## Routes

`routes` names a model for each step kind: `plan`, `act`, `judge`, `triage`. A step with no route uses `model`. Changing a route is a config change only.

## Spend cap

Each call is recorded in `.kaas-qa/spend.jsonl` with provider, model, tokens and cost, using `prices` (dollars per million tokens). When the spend for a provider reaches `budgetUsd`, the next call is refused with a plain error and no request is sent. The call that crosses the cap still completes. A budget needs a price for every model in use; a missing price is refused before the call. To start over, delete the ledger or raise the cap.
