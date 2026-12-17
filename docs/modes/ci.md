# ci

`kaas-qa ci` runs inside GitHub Actions. It reads the event and picks a plan.

| Event | Plan |
| --- | --- |
| `pull_request` | Build the verdict for the flows the diff reaches and post it as a check run. Needs `--url`. |
| `schedule`, `workflow_dispatch` | Run the schedules in `.kaas-qa/schedules.json` that are due. |
| anything else | Print why nothing ran and exit 0. |

Exit code is 1 when the verdict is `fail` or a schedule run fails, else 0. `--no-post` skips the check run. The check run is posted when `GITHUB_TOKEN` is set.

## Use it

Copy `templates/pr.yml` and `templates/nightly.yml` into `.github/workflows/`. Both use the composite action in `action.yml`, which installs kaas-qa from npm and runs `kaas-qa ci`. Set the repository variable `PREVIEW_URL` for the pull request workflow. The pull request workflow needs `fetch-depth: 0` so the diff has a base.

`ci` has no MCP tool because it reads the env of a CI job. Agents use the `pr` and `schedule` commands.
