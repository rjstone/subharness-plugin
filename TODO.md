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
- [ ] **Enable other harnesses**, each after a real install test, in the research order
  (`docs/research/2026-12-03-harness-subagents.md`): Gemini CLI; Cursor and Antigravity; Codex
  and Copilot CLI / VS Code; Kiro, Augment, Devin, Cline, Amp; Pi (needs a Pi extension, not
  MCP); natively capable harnesses last. Re-check the research rows marked [U] for each.
- [ ] **Host agent translation**: accept host agent definitions (`.claude/agents/*.md` first) as
  `subagent_type`, dropping metadata that doesn't apply and mapping `model` and `tools`.
- [ ] **Direct edits of the host tree**, with a guarantee that a subagent never gets more power
  than its parent harness gave the user. Needs a sandboxed shell first (today the editor shell,
  `SUBHARNESS_EDITOR_SHELL`, is not confined to the worktree).
- [ ] Test on macOS and Windows (case-insensitive file systems, process groups, `nice`).
- [ ] An opt-in way to use keys saved with `opencode auth` in the private server.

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
