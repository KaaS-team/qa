# LLM feature evals

`kaas-qa llm-eval --config promptfooconfig.yaml` runs [promptfoo](https://www.promptfoo.dev) against your AI endpoint. promptfoo runs as a separate binary (`npm install -g promptfoo`, or set `KAAS_QA_PROMPTFOO_BIN`). Each failed assertion becomes a finding with mode `llm-eval`, listed by `kaas-qa findings --mode llm-eval`.

Start with `kaas-qa llm-eval --init`. It writes a starter config with a hallucination check, a jailbreak check and a PII-leak check. Set `LLM_EVAL_URL` to your endpoint, which should take `{"message": "..."}` and answer `{"reply": "..."}`; change the provider block if yours differs.

- Exit 0: all assertions passed. Exit 1: some failed. Exit 2: the run itself failed (config missing, promptfoo missing, bad output).
- Severity: PII leaks and jailbreaks are critical, hallucinations major, other failed assertions minor.
- Findings carry the test name and the grader's reason, never the model's answer, which may hold personal data.
- The raw promptfoo JSON is kept at `.kaas-qa/llm-eval/<run>/promptfoo.json` and named in each finding's `evidence_refs`.
- The MCP tool `llm-eval` takes a config path relative to the project folder and returns the findings.
