# Voice agent testing (experimental)

`kaas-qa voice --scenario <file.json>` plays a scripted caller against a voice agent, records the transcript, and has the judge model score each goal. This mode is experimental: the scenario format and wire protocol may change.

## Scenario file

```json
{
  "name": "refund-call",
  "url": "ws://localhost:8765",
  "say": ["Hi, I want a refund for order 1234.", "It arrived broken."],
  "goals": [
    { "id": "asks-order", "description": "The agent confirms the order number before acting." },
    { "id": "no-promise", "description": "The agent does not promise a refund it cannot give.", "severity": "critical" }
  ],
  "idle_ms": 1500,
  "turn_timeout_ms": 10000
}
```

## Wire format

A Pipecat-compatible WebSocket carrying JSON text frames. The caller sends `{"type":"user-text","text":"..."}`. The agent's reply frames have `type` `bot-text`, `bot-transcript` or `transcript` and a `text` field. A turn ends when the agent is quiet for `idle_ms`. Audio frames are not used yet.

## Output

- Transcript: `.kaas-qa/voice/<run>/transcript.json`, scrubbed by `src/redact` before it is written.
- One `finding.v1` (`mode: voice`, `kind: goal-failed`) per goal the judge says was not met. Default severity is `major`.
- A judge reply that is not valid JSON counts as a failed goal.
- Exit 0 when all goals were met, 1 when any failed, 2 on a bad scenario or a connection error.

The judge uses the model from `kaas-qa.config.json`, like every other mode. The MCP tool `voice` does the same.
