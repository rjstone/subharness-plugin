# TODO

Open work for subharness and the harness plugin template it is built from. The layout is documented in
[`AGENTS.md`](AGENTS.md). Done items are removed (the history is in
git).

## Runtime test findings (v0.2.3, 2026-12-05)

Second runtime test (Claude Code, opencode 2.4.5, a paused server). Fixed on `fix/testing-2-findings`:
F4 (a guard stop took two graces) and F5 (a late interrupt ended a resumed turn empty).

- F2, accepted: grep's `path` can point at `.git`, so it can show `.git/config` (REFERENCE.md "Known gaps").
- [ ] A dead window's running task shows `running` in another window's `list` and `wait` until a
  subharness server starts (it is marked `interrupted` only at startup); `send_message` already
  adopts it. Checking the owner pid in `list`/`wait` would show `interrupted` sooner (minor).
- Passed with real Claude Code windows (testing 2): a harness killed mid-task leaves the task
  `interrupted` and `send_message` resumes it; two windows share the task list and refuse `stop`
  and `send_message` on the other window's running task.
- [ ] Provider retries: on a 5xx or a transport error opencode retries (`session.retry.scheduled`, up to ~11
  attempts with backoff; ~85 s for a refused connection, longer for a 500) and each retry emits a new
  `session.step.started`, so the idle guard never fires and the step counters grow (which can trigger
  `SUBHARNESS_READ_STEPS` / `STALL_STEPS`). Consider mapping retry events to their own event: not a step,
  and reported in progress ("retrying, attempt n").
- [ ] Not yet tested: runtime runs in harnesses other than Claude Code.

## subharness

- [ ] **Confirm `clientInfo` for Cursor, Antigravity, Kiro, Devin and Amp (Grok Build is done: `grok-shell-` prefix, verified live) with a
  logged-in probe**, and add exact names to the detection list (`mcp/src/client.ts`). Native
  shapes and install outputs are done for Gemini CLI, Antigravity, Cursor, Codex, Copilot CLI,
  VS Code and Kiro (the maintainer, 2026-12-04; `docs/superpowers/specs/2026-12-04-native-tool-shapes-design.md` on `maintenance`).
  Until then Cursor and Devin (which read the shared `.mcp.json`) get the `generic` shape unless
  the user sets `SUBHARNESS_CLIENT_TYPE`. `hermes-mcp-client` maps to augment; Nous Hermes Agent
  may send the same name. Check when Hermes is enabled.
- [x] **Grok Build** (`grok`): install and MCP tested with a no-login headless run
  (`GROK_MODELS_BASE_URL=<openai-compatible base>/v1 XAI_API_KEY=<any> grok -p ... --always-approve`);
  `clientInfo.name` is `grok-shell-<server name>`, matched by prefix; the `grok` shape mirrors its
  `spawn_subagent`, `get_command_or_subagent_output` and `kill_command_or_subagent`. This is the
  Grok Build Terminal UI (xAI's own CLI), not the Agents Window. A runtime subagent run with a model session is still untested.
- [x] **Grok Build Agents Window** (the Cursor desktop app, renamed; apt package `cursor` 3.32.25),
  run headless under Xvfb with no login: it loads the plugin from `~/.cursor/plugins/local/`, uses
  `.cursor-plugin/plugin.json` + `.mcp.json` over the root `plugin.json` (the server ran from the
  expanded `${CLAUDE_PLUGIN_ROOT}` path; `${CLAUDE_PLUGIN_DATA}` stays literal, so the state-dir
  fallback is used), and sends `clientInfo` `cursor-vscode` (now mapped to `cursor`). Needs network
  access to `api2/3/4.cursor.sh`, or every MCP server times out after 10 s. A model session needs a
  login. The legacy `cursor-agent` CLI's client name is `Cursor` (read from its 2026.12.02 bundle, not seen live; mapped to `cursor`).
- [ ] **At a Cursor marketplace submission**: the generated `.cursor-plugin/plugin.json` now inlines
  `mcpServers` without `{data}` env entries (template PR #8); confirm Cursor's checklist needs no
  `variables` entry for the built-in `${CURSOR_PLUGIN_ROOT}`.
- [ ] **Runtime tests with accounts**: a real subagent run from Gemini CLI, Codex, Antigravity,
  Grok Build, Copilot CLI, Kiro, Cursor, Augment, Devin and VS Code (only the install and, for Gemini CLI, Codex and
  Copilot CLI, the tool listing are tested; README "Install"). Augment: check that a plugin's
  `.mcp.json` server starts once a model session runs.
- Not planned:
  - **Pi: out of scope.** It needs a Pi-specific extension rather than MCP, and others already
    ship such extensions.
  - **Harnesses with capable native subagents** (Droid, Hermes, Kimi, Qwen, Kilo, opencode):
    deferred indefinitely.
- [ ] **Cline plugin form.** Generate a `cline/index.js` entry exporting an `AgentPlugin` whose
  `setup(api, ctx)` registers the MCP server, and a `package.json` `cline.plugins` key pointing
  at it (without that key `cline plugin install` tries to load every `.js`/`.ts` file in the
  repo). Skills would need `.cline/skills/` or `.claude/skills/`. Until then: manual
  `cline mcp add` (README).
- [ ] **Amp plugin form.** Generate one `amp/subharness.ts` (`export default function (amp)`,
  `amp.registerTool` with `defer: false` so the tools aren't hidden behind tool search) that
  proxies to the MCP server, served from a raw GitHub URL; Amp notarizes plugins server-side,
  so testing needs an Amp account. Until then: manual `amp mcp add` (README).
- [ ] **Host agent translation**: accept host agent definitions (`.claude/agents/*.md` first) as
  `subagent_type`, dropping metadata that doesn't apply and mapping `model` and `tools`.
- [ ] **Direct edits of the host tree**, with a guarantee that a subagent never gets more power
  than its parent harness gave the user. Needs a sandboxed shell first (today the editor shell,
  `SUBHARNESS_EDITOR_SHELL`, is not confined to the worktree).
- [ ] Test on macOS and Windows (case-insensitive file systems, process groups, `nice`).
- [ ] **Auto-sync of opencode credentials** (spec 2026-12-06, approach B): a setting such as
  `SUBHARNESS_AUTH_IMPORT=openrouter,opencode` that copies those integrations from the user's own
  store each time the private server starts. Today `auth import` copies once, by hand.
- [ ] A separate `reload` tool (never an argument of `config`, which stays read-only), only if a
  config edit turns out not to show up in a running server (it does today, live-checked with
  opencode 2.4.5).
- [ ] Live-test `auth login` with a person for OAuth and browser providers (a key-entry provider
  was tested under a terminal), and `opencode.jsonc` handling in `config`.
- [ ] **OS-level sandbox for editors** (bubblewrap on Linux) so `SUBHARNESS_EDITOR_SHELL` can be
  confined to the worktree; permission-rule denies alone needed many fix rounds.
- [ ] Other sub-harnesses behind the `Backend` interface.
- [ ] Per-harness agents and commands wrapping the tools (a Claude Code agent or command first).
- [ ] Allow opencode's built-in agents (`build`, `general`, `explore`, `plan`) again once their
  session-level permissions are verified to honour subharness's deny-all-first rules.

## Deferred minors from the v0.1 reviews (for v0.1.x)

Details and reasons are in `docs/superpowers/plans/2026-12-03-subharness-v0.1-ledger.md` on the `maintenance` branch.

- [ ] After a reboot, a reused process id can make a dead window's task look owned and running.
- [ ] Stale-lock removal is check-then-delete: two servers can race on a stale registry lock.
- [ ] Tasks of a window that died show as running until some server restarts (`wait` on one
  now marks it interrupted; `list` still shows it running).
- [ ] `cat /dev/zero` (and similar) runs until the guards stop it.
- [ ] An in-repo symlink pointing at `.opencode` gets past the string-based path denies.
- [ ] Orphan worktree when session creation fails after the worktree is made; startup `.git`
  restore can repeat its message.
- [ ] A mistyped model waits about 3 s per retry before failing.
- [ ] Config gaps: very large integers, `${`-only values, case-sensitive mode values.
- [ ] Duplicate error string; `stop` reads "Error: stopped by the caller".
- [ ] Tests: the `opencode.live` mock test is flaky (it should wait for the mock provider to
  load); the live MCP check is weak; `agents.live` leaves temp folders in `/tmp`; other test
  gaps listed in the ledger.
- [ ] Docs: the design doc's macOS line (`docs/` on the `maintenance` branch).
- [ ] A server that holds a pruned record in memory writes it back to `tasks.json`
  (`registry.ts` merge).
- [ ] A detached private opencode server outlives a SIGKILLed MCP server: write a pid file and
  reap leftovers at startup.
- [ ] With isolation, a `cwd` in a subfolder should map to the same subfolder in the worktree.
- [ ] The registry re-reads the whole `tasks.json` on every get and blocks on `Atomics.wait`
  while locked.
- [ ] Reader shell gap: a bundled short option such as `git diff -pO/abs/file`.
- [ ] `stop`: a run that settles just after the 10 s grace could have its final record replaced
  by the "abandoned" one. Microtasks drain before the grace timer fires, so no window was found;
  a guard would be untestable.

## Follow-ups from the first build

- [ ] Validate `plugin.json` and `mcp.json` against vendored Agent Plugins 1.0 JSON schemas in
  CI (the generator only checks the config today).
- [ ] Add `agy plugin validate --strict .` (Antigravity) and `hermes plugins validate` to
  `scripts/ci.sh` once they install on a CI runner.
- [ ] **Sync pull requests from the template.** Today drift is only a CI warning, and someone
  runs the drift script with `--apply` in each plugin repo by hand (`AGENTS.md`, "Staying in step
  with the template"). Wanted eventually
  (the maintainer, 2026-11-28; not urgent): a reusable workflow in `rjstone/plugin-marketplace`, in the
  style of `github-ninja-plugin`'s `upstream-sync.yml`, that runs `--apply` on a schedule or when
  the template changes and opens or updates one PR per plugin repo. It needs `contents: write` and
  `pull-requests: write`, and either the repo setting "Allow GitHub Actions to create and approve
  pull requests" or a GitHub App token, so that the PR's checks run.
- [ ] Example optional parts as a second fixture or a docs page: an agent, a Claude hook with
  `run-hook.cmd`, `hooks/hooks-cursor.json`, an MCP server, `.opencode/plugins/<name>.js`, a
  Pi extension.

## Test before relying on it

Each item names the conflict number in `AGENTS.md` where there is one. Use a throwaway repo made
from the template, one real install per harness.

- [x] **Cursor**: with both a root `plugin.json` and `.cursor-plugin/plugin.json`, Cursor 3.32.25
  uses `.cursor-plugin/` (its `.mcp.json`), 2026-12-04 (conflict 9).
- [ ] **Codex**: root Agent Plugins `plugin.json` with `extensions.com.openai` vs
  `.codex-plugin/plugin.json` (superpowers' choice). Install both forms (conflict 13), and
  confirm `hooks: {}` stops Codex loading `hooks/hooks.json` (conflict 12).
- [ ] **Copilot CLI and VS Code**: with a root Agent Plugins `plugin.json`, do they still load
  `agents/` and hooks from the Claude layout, or only `skills/`, `mcp.json` and
  `com.github.copilot/` (conflict 1)? superpowers has no root `plugin.json`.
- [ ] **Claude Code**: does `.mcp.json` load with Agent Plugins extras (`$schema`, `type` per
  server)? If yes, `mcp.json` and `.mcp.json` could become one file (conflict 2).
- [ ] **Antigravity**: agents with Claude model names (`model: sonnet`) (conflict 6), and whether
  `agy plugin validate --strict` installs and runs on a CI runner.
- [ ] **Kiro**: does `${PLUGIN_ROOT}` expand in `mcp.json`?
- [ ] **Hermes**: the docs put a native `plugin.yaml` at the plugin root (no `.hermes-plugin/`).
  Which form does `hermes plugins install <owner>/<repo>` load when a root `plugin.yaml` and the
  Agent Plugins `plugin.json` both exist?
- [ ] **opencode**: `opencode plugin add github:<owner>/<repo>` with root `package.json`
  `exports["."]` and the `index.js` directory form, on the pinned v2 version (superpowers' pattern).

Settled by superpowers (no test needed):

- Pi installs from the repo root through `package.json` (`keywords: ["pi-package"]`,
  `pi.extensions`, `pi.skills: ["./skills"]`); opencode and Pi share that `package.json`.
- Cursor hooks go in a separate file named by `.cursor-plugin/plugin.json`
  (`hooks/hooks-cursor.json`, `version: 1`, camelCase events, relative command).

## Research

- [ ] **Re-audit the `OPENCODE_` environment prefix allowlist** (`mcp/src/env.ts`) on each opencode upgrade: read the new
  release's environment variables for any that weaken a protection (like `OPENCODE_DISABLE_SANDBOX`, `OPENCODE_SANDBOX_*`,
  project-config switches or plugin and config paths) and strip or pin them in `mcp/src/opencode.ts`.
- [ ] **Agent Plugins 1.1** (draft): read the rest of the spec (root `hooks.json`,
  `displayName`, icon) and re-check conflict 4 once it is final.
- [ ] **Cursor**: read `cursor/plugin-template` for anything the reference page left out. The
  reference page scraped on 2026-12-01 came back branded "Grok Build" (docs.grok.com) with the
  same paths: check whether that rebrand changes anything.
- [ ] Re-check every harness's docs before the first release of the template: several formats
  changed in 2026.
