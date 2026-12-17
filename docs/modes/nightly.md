# Nightly plan

`kaas-qa nightly` runs one plan: the regression suite, a knowledge re-crawl, then each configured mode (visual, a11y, security, load budget, fuzz).

Each step is time-boxed and can be skipped. A step that fails or runs out of time is recorded, and the next step still runs.

## Config

Add a `nightly` block to `kaas-qa.config.json`:

```json
{
  "nightly": {
    "url": "https://staging.example.com",
    "timeout_s": 1800,
    "skip": [],
    "modes": [{ "name": "a11y", "command": ["a11y", "--url", "https://staging.example.com"], "timeout_s": 600 }]
  }
}
```

A mode step runs the named kaas-qa command. Exit 0 or 1 is a normal result (1 means it found problems, which it writes as findings). Any other exit code fails the step.

## Flags

- `--skip <step>` skips a step. Repeat it for more.
- `--only <step>` runs just the named steps.
- `--timeout <seconds>` sets the time box for steps that name none.
- `--json` prints the digest.

Exit code is 0 when every step passed or was skipped, and 1 otherwise.

## Digest

Written to `.kaas-qa/nightly/<date>.json`: each step's status, duration and note, plus `new_findings`, the open findings whose fingerprint was not seen on an earlier night. Fingerprints seen so far live in `.kaas-qa/nightly/state.json`. Notify reads the digest.
