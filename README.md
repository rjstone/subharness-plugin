# subharness: maintenance branch

This orphan branch holds the project files that a plugin install does not need, so they stay out
of the tagged `main` branch that marketplaces and plugin installers clone (several of them, such
as the claude.ai marketplace sync, shallow-clone the whole repo).

| Path | What it is |
|---|---|
| `docs/research/` | harness and opencode research, spikes and their evidence |
| `docs/acceptance/` | acceptance-test notes; open test feedback: `docs/acceptance/TESTING-claude.md` |
| `docs/superpowers/` | specs and plans written with the superpowers skills (`specs/`, `plans/`) |

Paths are the same as they were on `main`, so links of the form `docs/...` still resolve here.

## Working on it

Check the branch out next to your `main` clone instead of switching branches:

```sh
git fetch origin maintenance
git worktree add ../subharness-maintenance maintenance
```

Commit specs, plans and research here, and code on `main` (through a branch and a pull request).
A spec or plan written on a feature branch moves here before that branch merges.
