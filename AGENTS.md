# AGENTS.md (maintenance branch)

Notes for agents working on this branch (specs, plans, research and acceptance notes; code lives on `main`).
See README.md for the layout.

## Open items to act on

- **[docs/acceptance/TESTING-claude.md](docs/acceptance/TESTING-claude.md)** (2026-12-07, v0.4.0): Claude's
  test of the Claude Code install - what worked, where the plugin is too restrictive (reader cannot verify,
  all-or-nothing editor shell, no web, env-only settings), suggested configuration shortcuts (settings file,
  model aliases, profiles, `config set`) and the state-directory move (one `$XDG_STATE_HOME/subharness/`,
  worktrees next to the repo, opt-in shared auth). Not yet acted on: check it before the next plan.
