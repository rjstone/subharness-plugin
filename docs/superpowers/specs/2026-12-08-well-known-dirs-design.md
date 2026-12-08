# Well-known directories and per-repo worktrees (short design)

Date: 2026-12-08. Status: approved design pending; plan next.

## Why

Today subharness's state depends on the harness: Claude Code passes `${CLAUDE_PLUGIN_DATA}`, others fall
back to `~/.local/state/subharness`. Keys, tasks and worktrees are hard to find, `auth login` needs the exact
`SUBHARNESS_STATE_DIR` prefix, and two harnesses don't share a task list. Worktrees sit far from the repo,
so the user can't easily see or review them (feedback: `docs/acceptance/TESTING-claude.md`).

## Goals

- One location for every harness, beside opencode's own folders, named `subharness`.
- Private server config is layered: the user's `~/.config/opencode` is read, `~/.config/subharness` overrides it.
- Worktrees live in the repo they belong to, visible but out of the way: `repo/.subharness/worktrees/<id>`.

Non-goals: migrating existing state; permission levels and profiles (next discussion).
Anti-goals: hiding worktrees; writing anything a user would commit by accident; touching the main harness's
own folders (`.claude/worktrees` etc.).

## Layout (Linux/macOS; XDG variables respected when set)

| Path | What |
|---|---|
| `~/.config/subharness/opencode.json` | private server config, via `OPENCODE_CONFIG` (a file), layered over `~/.config/opencode` |
| `~/.local/share/subharness/opencode/` | private server data (`XDG_DATA_HOME=~/.local/share/subharness`), incl. its `auth.json` |
| `~/.local/state/subharness/` | subharness's `tasks.json`, shared by all harnesses |
| `~/.local/state/subharness/opencode/` | private server state |
| `~/.cache/subharness/opencode/` | private server cache |
| `repo/.subharness/worktrees/<id>` | editing subagents' checkouts (git admin data stays in `.git/worktrees/`) |
| `repo/.git/info/exclude` | `.subharness/` appended once if no line already matches |

The `opencode` level under share/state/cache is forced: opencode appends it to each XDG base and (2.4.5)
has no per-directory override except `OPENCODE_CONFIG_DIR`.

Windows: the same scheme beside wherever opencode puts its folders there (builder to confirm opencode's
Windows paths; today's `%LOCALAPPDATA%\subharness` stays the state root unless that disagrees).

## Approaches considered

1. **Well-known XDG locations + per-repo `.subharness/` (picked).** Consistent, visible, no harness collision.
2. Harness-native worktree folders (`.claude/worktrees`) with `.git/subharness` fallback: rejected by the
   user; inconsistent across harnesses and risks stepping on the main harness.
3. `repo/.git/worktrees/<id>`: rejected; that is git's own admin folder.

## Decisions

- `SUBHARNESS_STATE_DIR` remains an explicit override of the state root; `mcp/servers.json` stops passing
  `{data}` for it (the user, 2026-12-08: plugin data folder only when explicitly requested).
- Existing installs start fresh (the user). `config` notes when keys or tasks exist in the old
  plugin-data location and prints the command to copy `auth.json` over. Old worktrees keep working where
  git recorded them.
- `config` and the `auth login` command print the new paths; the `SUBHARNESS_STATE_DIR=` prefix goes away
  when it's the default.
- Read-only guards that reference the worktree root (`ops.ts:313`) move to `repo/.subharness/worktrees`, so
  a reader cannot reach other tasks' checkouts.

## Left to the builder

- Confirm `OPENCODE_CONFIG_DIR` layers over the global config rather than replacing it (live check with
  2.4.x). If it replaces, stop and report: layering would need us to merge the two configs ourselves.
- Exclude-file edits: create `.git/info/` if missing; use the common git dir for repos that are themselves
  worktrees; never edit `.gitignore`.
- Tests for each path rule, the exclude edit (idempotent), and the old-location notice.
- README/REFERENCE.md updates.

## As built

- 2026-12-08, opencode 2.4.5: `OPENCODE_CONFIG_DIR` *replaces* the global config folder; `OPENCODE_CONFIG` (one
  file) layers over it and a missing file is fine. So the private server gets `OPENCODE_CONFIG=~/.config/subharness/opencode.json`
  (`.jsonc` if that exists). Only that file is read from `~/.config/subharness/`.
