# Claude Code testing, v0.4.0 (2026-12-07): observations and suggestions

Tester: Claude (Claude Code cloud session, Linux container, egress proxy that injects provider keys).
Status: open notes for the next round of work on the plugin. Not yet acted on.

## Setup

- Install: `claude plugin marketplace add rjstone/plugin-marketplace`, then
  `claude plugin install subharness@rjstone` -> v0.4.0 (48a69d4), built `mcp/dist/server.js` present.
- opencode: not preinstalled; `npm install -g @opencode/cli` gave 2.4.5, but npm's global bin
  (`/opt/nvm/versions/node/v24.22.3/bin`) was not on `PATH`, so `SUBHARNESS_OPENCODE_BIN` had to be set.
  Node 24.22.3.
- The server was driven directly over stdio by a small MCP client (clientInfo `claude-code`), with
  `SUBHARNESS_STATE_DIR` pointed at a scratch folder. Shape detected: `generic`.
- Test project: a throwaway git repo with one file, `calc.py` (`add` returns `a - b`).

## What worked

- `tools/list`: `agent, send_message, wait, stop, list, models, config`, with sensible parameters.
- `config` (4 s): the best part. It found every proxy-injected provider (OpenCode Go/Zen, OpenRouter,
  the Console providers, TypeSafe) from placeholder `*_API_KEY` variables, named the exact file to edit
  (`~/.config/opencode/opencode.json`, "does not exist yet; create it"), explained why project config is
  ignored, and printed a ready `auth login` command. No key was ever shown.
- `models` with `filter: "kimi"` (0.7 s): loose matching across providers, variants listed.
- Read-only review, `opencode-go/deepseek-v4.1-flash` (37 s, 11 steps): found the operator bug and a
  second real defect (the file had literal `\n` text instead of newlines). It also said plainly that it
  could not run the interpreter to confirm.
- Worktree edit (same model): fixed the operator on branch `subharness/w8ccb83d9382`, change left
  uncommitted, as documented. It moved to the background at 45 s.

## Where it is too restrictive

1. **The reader cannot verify anything.** The read-only shell allows a few commands, and any argument
   starting with `.` or `/` is refused (so `git log -- .github` fails). In the test it could not
   compile-check its own finding. Suggest a "verify" mode that may run builds and tests in a sandbox.
2. **The editor's shell is all or nothing.** It is either off or fully unsandboxed
   (`SUBHARNESS_EDITOR_SHELL=true`). A middle setting, for example `SUBHARNESS_EDITOR_SHELL=sandbox`
   (commands run inside the worktree under bubblewrap, no network, empty environment), covers most
   "run the tests" needs. A working bwrap wrapper exists in rjstone/getpostingboard
   (`.claude/skills/fast-agent/scripts/bwrap_env.py`, escape tests included).
3. **No web access for any agent type.** A read-only research agent allowed webfetch and websearch
   would be safe and useful.
4. **Settings only come from environment variables.** Under Claude Code they are fixed when the
   harness starts, so changing the default model means restarting.

## Configuration shortcuts worth adding

- A settings file, for example `~/.config/subharness/config.json` or a `"subharness"` key in the
  global `opencode.json`, re-read on each call the way provider config already is.
- Model aliases, for example `cheap=opencode-go/deepseek-v4.1-flash`, `review=opencode-go/kimi-k3.1-pro`.
- Named profiles that bundle model, agent type, isolation, shell and web settings, so one word replaces
  four arguments: `profile: "review"` (reader + kimi), `profile: "fix"` (editor + worktree + sandboxed
  shell), `profile: "research"` (reader + web).
- A `config set` action so the agent can change a default or add an alias mid-session, written to
  that settings file.

## State directories (supports the planned move to well-known locations)

- Today the folder depends on the harness: in Claude Code it is `${CLAUDE_PLUGIN_DATA}`; Cursor leaves
  that literal and falls back to `~/.local/state/subharness`; the `auth login` command only works if you
  copy the exact `SUBHARNESS_STATE_DIR` that `config` prints.
- Suggested: one location for every harness, `$XDG_STATE_HOME/subharness/` (next to opencode's own
  `~/.local/state/opencode/`), with the plugin data folder used only when explicitly requested. Then
  `auth login` needs no prefix and two harnesses share one task list.
- Keys: keep them separate from the user's opencode by default (the private-server reasoning is sound),
  plus an opt-in such as `SUBHARNESS_SHARE_AUTH=opencode` that reads `~/.local/share/opencode/auth.json`
  in place instead of copying it.
- Worktrees: today `<state>/worktrees/<id>`, far from the project and hard to find for review. Put them
  next to the repo (`<repo>/../<repo>.subharness/<id>`) or under `<repo>/.git/subharness/`; the branch
  name alone does not say where to look.

## Integration note (host-side, not a plugin bug)

The tester's environment guards subagent spawns with a PreToolUse hook that matched the older
opencode-subagent tool names only; `mcp__plugin_subharness_subharness__agent` / `send_message` were not
covered, so the plugin was uninstalled there until the plugin is reworked. Worth a line in REFERENCE.md:
hosts that gate subagent tools by name should add `mcp__plugin_subharness_.*__(agent|send_message)`.

## Smaller observations

- A one-shot MCP client that exits after a foreground call that moved to the background stops the
  server, so the task is later marked `interrupted` (documented; `send_message` resumes it).
- When opencode is installed but not on `PATH`, the server could look in `$(npm prefix -g)/bin` before
  giving up, or say so in its error.
