---
name: kaas-qa-loop
description: Verify your own work with kaas-qa before you say a change is done. Use after you change app code, when asked to check, test or verify a change, or when a kaas-qa run failed.
---

# Verify with kaas-qa, then fix what it finds

Do not say "done" until kaas-qa has passed. The kaas-qa MCP server runs plain-English tests against the running app and tells you what broke.

## Setup

If the `kaas-qa` tools are missing, run `npx kaas-qa mcp configure --client claude-code` in the project, then restart Claude Code. The default scope allows runs. Add `--scope read` for a connection that can only look.

## The loop

1. Start the app and note its URL.
2. Call `runs-start` with `url`. Pass `tests` to run only the cases your change touches. It returns a run id at once.
3. Call `runs-get` with that id until `status` is `finished`. Wait a few seconds between calls.
4. If every case passed, report that, with the run id. Stop.
5. For each failed case, read `what_broke` in the `runs-get` reply. Call `evidence-get` for the step, console errors and failed requests. Call `issues-list` with `status: "open"` for the open issue.
6. Find the cause in the code and fix the app. Do not edit the test to make it pass unless the test is wrong, and say so when you do.
7. Call `runs-rerun` with the failed run id. It reruns only what failed. Go back to step 3.
8. After three failed rounds on the same case, stop. Report what you tried and what the evidence shows. Use `issues-update` to add a comment.

## Rules

- Read the failure before you change code. Quote it in your reply.
- Never mark an issue `fixed` yourself. A passing rerun does that.
- Use `issues-update` with `wont-fix` only when the user tells you to.
- You cannot delete runs, cases or issues. Do not look for a way.
- Use `cases-list` to see what is tested and `knowledge-get` to see the app's routes before you write a new test.
