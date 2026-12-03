# The agent loop, recorded

A coding agent says it is done. kaas-qa verifies, says what broke, the agent fixes it, and the rerun passes. This is a real run of `node docs/demo/loop.ts` on 2026-11-26 against the fixture app in `docs/demo/app`, which has one seeded bug.

## What is real and what is not

- Real: the MCP protocol handler, every tool call and reply below, Chromium driving the app, the run and issue records on disk.
- Scripted: the model. The loop uses the rule-based `ScriptedModelClient` from `tests/fixtures`, so the run makes no model calls. The failure text below comes from that client. A live model gives its own wording.
- Not shown: evidence. When this transcript was recorded the runner did not write evidence bundles, so `evidence-get` said `available: false` and returned only the failure text. The runner writes them now: a fresh run reports `has_evidence: true`, and `evidence-get` returns `available: true` with each step's text, console errors, failed requests and screenshot.
- The port is replaced with `localhost:4173` so the transcript is stable.

## The seeded bug

The contact form should greet the visitor by name. In `docs/demo/app/contact.html` the thank you line reads the Message field instead of the Your name field. The test expects "Thanks, Ada" and the page says "Thanks, ".

## Run it yourself

```
KAAS_QA_CHROMIUM=/path/to/chromium node docs/demo/loop.ts
```

Leave `KAAS_QA_CHROMIUM` unset to use Playwright's own Chromium.

## Transcript

Lines starting with `>` are tool calls from the agent. The rest is what kaas-qa sent back.

```
## Step 1: the agent says done. kaas-qa checks.

> runs-start {"url":"http://localhost:4173"}
{
  "id": "run-20261126202648998",
  "status": "running",
  "trigger": "mcp",
  "target_url": "http://localhost:4173",
  "started_at": "2026-11-26T20:26:48.998Z",
  "ended_at": null,
  "total": 1,
  "passed": 0,
  "failed": 0
}

> runs-get {"run_id":"run-20261126202648998"}
{
  "id": "run-20261126202648998",
  "status": "finished",
  "trigger": "mcp",
  "target_url": "http://localhost:4173",
  "started_at": "2026-11-26T20:26:48.998Z",
  "ended_at": "2026-11-26T20:26:50.814Z",
  "total": 1,
  "passed": 0,
  "failed": 1,
  "cases": [
    {
      "test_id": "contact-form",
      "status": "failed",
      "duration_ms": 1803,
      "what_broke": "contact-form: Could not complete \"A thank you message greets Ada\": ScriptedModelClient: no status \"Thanks, Ada\" in snapshot for \"A thank you message greets Ada\"",
      "has_evidence": false
    }
  ]
}

> evidence-get {"run_id":"run-20261126202648998","test_id":"contact-form"}
{
  "run_id": "run-20261126202648998",
  "test_id": "contact-form",
  "what_broke": "contact-form: Could not complete \"A thank you message greets Ada\": ScriptedModelClient: no status \"Thanks, Ada\" in snapshot for \"A thank you message greets Ada\"",
  "available": false,
  "steps": []
}

> issues-list {"status":"open"}
{
  "issues": [
    {
      "id": "issue-1",
      "title": "contact-form failed",
      "status": "open",
      "test_id": "contact-form",
      "run_id": "run-20261126202648998",
      "summary": "contact-form: Could not complete \"A thank you message greets Ada\": ScriptedModelClient: no status \"Thanks, Ada\" in snapshot for \"A thank you message greets Ada\"",
      "comments": [],
      "created_at": "2026-11-26T20:26:50.814Z"
    }
  ]
}

## Step 2: the agent reads what broke and fixes the app.
edit docs/demo/app/contact.html: the thank you line read the Message field, now it reads the Your name field
- r.textContent = 'Thanks, ' + document.getElementById('msg').value;
+ r.textContent = 'Thanks, ' + document.getElementById('name').value;

## Step 3: the agent reruns what failed.

> runs-rerun {"run_id":"run-20261126202648998"}
{
  "id": "run-20261126202650818",
  "status": "running",
  "trigger": "mcp",
  "target_url": "http://localhost:4173",
  "started_at": "2026-11-26T20:26:50.818Z",
  "ended_at": null,
  "total": 1,
  "passed": 0,
  "failed": 0
}

> runs-get {"run_id":"run-20261126202650818"}
{
  "id": "run-20261126202650818",
  "status": "finished",
  "trigger": "mcp",
  "target_url": "http://localhost:4173",
  "started_at": "2026-11-26T20:26:50.818Z",
  "ended_at": "2026-11-26T20:26:51.455Z",
  "total": 1,
  "passed": 1,
  "failed": 0,
  "cases": [
    {
      "test_id": "contact-form",
      "status": "passed",
      "duration_ms": 631,
      "what_broke": null,
      "has_evidence": false
    }
  ]
}

> issues-list {"status":"fixed"}
{
  "issues": [
    {
      "id": "issue-1",
      "title": "contact-form failed",
      "status": "fixed",
      "test_id": "contact-form",
      "run_id": "run-20261126202648998",
      "summary": "contact-form: Could not complete \"A thank you message greets Ada\": ScriptedModelClient: no status \"Thanks, Ada\" in snapshot for \"A thank you message greets Ada\"",
      "comments": [],
      "created_at": "2026-11-26T20:26:50.814Z"
    }
  ]
}
```
