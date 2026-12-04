# TODO

Open work for subharness and the harness plugin template it is built from. The layout is documented in
[`AGENTS.md`](AGENTS.md). Done items are removed (the history is in
git).

## subharness

- [ ] **Publish to npm** (`subharness-mcp`, or a scoped name if taken) with trusted publishing
  (OIDC) in the release workflow, then switch `mcp/servers.json` to a pinned
  `npx -y subharness-mcp@<version>`, keeping the local bundle as the documented alternative.
  Template changes it needs (a `{version}` placeholder, a publish step) go into the template or
  `plugin-marketplace` first.
- [ ] **Enable other harnesses** (in progress, the maintainer, 2026-12-04), in the research order
  (`docs/research/2026-12-03-harness-subagents.md`), re-checking the rows marked [U]. For each:
  turn its generator output on, install the plugin in the real harness (diagnostic logs are
  enough where there is no subscription), then add its native-shaped tools and detection strings.
  1. Gemini CLI.
  2. Cursor and Antigravity.
  3. Codex, Copilot CLI and VS Code.
  4. Kiro, Augment, Devin, Cline and Amp.
  - **Pi: out of scope.** It needs a Pi-specific extension rather than MCP, and others already
    ship such extensions.
  - **Harnesses with capable native subagents** (Droid, Hermes, Kimi, Qwen, Kilo, opencode):
    deferred indefinitely.
- [ ] **Native-shaped tools per harness** (the maintainer, 2026-12-04): the MCP server shows tool
  names, parameters and descriptions shaped like the host harness's own subagent tools (Claude
  Code's `Agent`/`SendMessage`, Gemini CLI's `invoke_agent`, Codex's `spawn_agent`, ...), and the
  generic shape otherwise. The Phase A install tests and native schemas are in
  `docs/research/2026-12-04-harness-phase-a/`. Detecting the harness,
  most reliable first (the maintainer: `clientInfo` can change without warning):
  1. **Set by us:** `--client-type <claude|gemini|...>` or `SUBHARNESS_CLIENT_TYPE`, written by
     the generator into each harness's own MCP file. Files shared by several harnesses
     (`.mcp.json`: Claude, Cursor, Augment, Devin, Droid; `mcp.json`: Codex, Copilot, VS Code,
     Kiro) can't name one harness, so those fall through to 2.
  2. **Environment markers** scoped to the plugin's server: only Copilot's `COPILOT_PLUGIN_ROOT`
     (or which variables a shared file's values were expanded from). Session-wide markers
     (`CLAUDECODE`, `GEMINI_CLI`, `CLINE_CONNECTOR_CLI_LAUNCH`) are inherited by every shell the
     harness starts, so another harness run from there would carry them: not used.
  3. **`clientInfo.name`**, exact match only (Augment sends `hermes-mcp-client`; `gemini mcp
     list` sends `mcp-test-client`, which is not a session).
  `clientInfo` is self-reported: use it only to choose the shape, never for permissions.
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
- [ ] An opt-in way to use keys saved with `opencode auth` in the private server.
- [ ] **OS-level sandbox for editors** (bubblewrap on Linux) so `SUBHARNESS_EDITOR_SHELL` can be
  confined to the worktree; permission-rule denies alone needed many fix rounds.
- [ ] Other sub-harnesses behind the `Backend` interface.
- [ ] Per-harness agents and commands wrapping the tools (a Claude Code agent or command first).
- [ ] Allow opencode's built-in agents (`build`, `general`, `explore`, `plan`) again once their
  session-level permissions are verified to honour subharness's deny-all-first rules.

## Deferred minors from the v0.1 reviews (for v0.1.x)

Details and reasons are in `docs/superpowers/plans/2026-12-03-subharness-v0.1-ledger.md`.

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
- [ ] Docs: README note on the state-dir environment variables; the design doc's macOS line.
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

- [ ] **Cursor**: which wins when both a root `plugin.json` and `.cursor-plugin/plugin.json`
  exist (conflict 9)? superpowers ships only `.cursor-plugin/`, so this is not shown there.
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

- [ ] **Agent Plugins 1.1** (draft): read the rest of the spec (root `hooks.json`,
  `displayName`, icon) and re-check conflict 4 once it is final.
- [ ] **Cursor**: read `cursor/plugin-template` for anything the reference page left out. The
  reference page scraped on 2026-12-01 came back branded "Grok Build" (docs.grok.com) with the
  same paths: check whether that rebrand changes anything.
- [ ] Re-check every harness's docs before the first release of the template: several formats
  changed in 2026.
