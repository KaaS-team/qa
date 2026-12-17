# Visual mode

`kaas-qa coverage visual compare` diffs every screenshot in `<dir>/actual` against `<dir>/baseline`. Each diff over the threshold gets a model triage label and lands as a `finding.v1` with `mode: visual`. `kaas-qa coverage visual approve [step...]` promotes the new screenshots to baselines and resolves their findings. The MCP `coverage` tool takes the same arguments.

## The diff engine

Visual mode runs [odiff](https://github.com/dmtrKovalenko/odiff) as a binary through `resolveTool`. Install it with `npm install -g odiff-bin`, or point `KAAS_QA_ODIFF_BIN` at it. When odiff is missing, the built-in pixel diff runs instead with the same options, and the output says so. Any other odiff failure is an error, never a silent fallback.

| odiff exit | Meaning |
| --- | --- |
| 0 | Same image |
| 21 | Size changed: always over the threshold |
| 22 | Pixels changed: the count and share come from `--parsable-stdout` |

odiff reports its share over the whole image. The built-in diff reports it over the pixels outside ignored regions.

## Config

All keys sit under `coverage.visual` in `kaas-qa.config.json`.

| Key | Default | Meaning |
| --- | --- | --- |
| `dir` | `.kaas-qa/visual` | Holds `baseline/`, `actual/` and `diff/` |
| `pixelThreshold` | `0.1` | Colour distance, 0 to 1, above which a pixel counts as changed |
| `maxDiffRatio` | `0` | Share of changed pixels, 0 to 1, above which a step fails |
| `antialias` | `true` | Ignore antialiased edges. odiff gets `--antialiasing`; the built-in diff skips a pixel whose colour sits next to it in the other image |
| `masks` | `[]` | `{x, y, width, height}` regions ignored in every step |
| `ignore` | `[]` | `{step, x, y, width, height}` regions ignored in one step only |
| `triage` | `true` | Ask the model to label each diff over the threshold |

Regions use whole, non-negative pixel numbers. odiff receives them as `--ignore=x1:y1-x2:y2` with inclusive corners.

## Triage

For each step over the threshold, the model named in `kaas-qa.config.json` (the same `ModelClient` the runner uses) gets the step name, the changed pixel count and share, and the box around the change. It answers with a label and a one-line reason:

| Label | Finding severity |
| --- | --- |
| `bug` | major |
| `intended` | info |
| `noise` | minor |

A reply that is not one of the three labels, or a model that fails, leaves the diff untriaged at severity major with the reason in `detail`. Pass `--no-triage`, or set `triage: false`, to skip the model. No model is loaded when nothing changed.

## Findings

Each finding has kind `visual-change`, fingerprint `visual:<step>` (stable across runs), and evidence refs for the diff image, the actual screenshot and the baseline. Findings are written with `writeFindings` under `.kaas-qa/findings/<run>/`. Approving a step writes its open visual findings back with `status: resolved`.

## Tests

`node --test test/visual.test.ts test/coverage/` runs with a fake odiff script on PATH and the recorded model fake. One test removes odiff from PATH and proves the built-in diff runs. A real odiff binary does not run in the cloud check.
