# sync

`kaas-qa sync` turns findings into issues, one per fingerprint, and syncs them with Jira or Linear.

    kaas-qa sync [--config <file>] [--resolve-after <n>] [--dry-run] [--json]

- A finding not seen for `n` runs in a row resolves. The default is 3.
- With `--config`, sync pulls state from the tracker first: a ticket closed there resolves here. It then files new issues there.
- `--dry-run` changes nothing and calls no tracker.

The config file names the tracker and a token file, never the token:

    {"tracker": "jira", "site": "...", "project": "...", "email": "...", "tokenFile": "<path>"}
    {"tracker": "linear", "teamId": "...", "tokenFile": "<path>"}

The MCP tool `sync` takes the same options.
