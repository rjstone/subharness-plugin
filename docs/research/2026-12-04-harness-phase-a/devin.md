# Devin CLI - Phase A report (research only: CLI could not be installed)

Date: 2026-12-04. Work dir /tmp/hx/devin (plugin copy in plugin/, docs saved in /tmp/hx/docs/devin-*.md).

## 1. Generator
Devin reads, in order, `.devin-plugin/plugin.json` > `.claude-plugin/plugin.json` > root `plugin.json` (docs plugins/overview.md). Switched on `agentPlugins` (claude already on). `node scripts/build.ts` -> wrote `plugin.json`, `mcp.json` (11 files); `--check` ok, rc 0. No `.devin-plugin/` output exists in the generator (would need a new `devin` harness switch if wanted).

IMPORTANT precedence finding: with both `claude` and `agentPlugins` on, Devin picks `.claude-plugin/plugin.json` (Claude layout), not the root Agent Plugins manifest. The docs say the Agent Plugins runtime conventions (`${PLUGIN_DATA}`, `PLUGIN_ROOT`/`PLUGIN_DATA` env for stdio servers, `${PLUGIN_ROOT}` in `mcp.json`) "apply only to plugins whose manifest is the root plugin.json; Devin and Claude layouts behave exactly as before". So Devin will load our `.claude-plugin/` manifest, read root `.mcp.json` (wins over `mcp.json` on name collision) and expand `${CLAUDE_PLUGIN_ROOT}` only; `${CLAUDE_PLUGIN_DATA}` is documented nowhere for Devin and stays literal [doc-derived]. `config.ts stateDir()` already falls back to `~/.local/state/subharness` when the value contains `${`, so this is harmless. Devin also loads root `AGENTS.md` as an always-on rule (known conflict 5).

## 2. Install the harness: FAIL (blocked hosts)
Official: `curl -fsSL https://cli.devin.ai/install.sh | bash` -> `curl: (56) CONNECT tunnel failed, response 403` (`[agent-proxy]` no rule allows host). Also blocked: `static.devin.ai` (Windows installer and `setup.sh` path). `docs.devin.ai` is reachable (docs fetched). No npm package found (`@devin/cli`, `@cognition/devin-cli`, `@devin-ai/cli` 404; `devin-cli` is an unrelated 0.0.1 placeholder [U]). Homebrew cask `devin-cli` not tried (no brew).
Maintainer must allow: cli.devin.ai and static.devin.ai (binary download host unknown; the install script may fetch from a further host).

## 3-4. Plugin install / MCP probe: NOT RUN
Documented commands: `devin plugins install <owner/repo | git URL | local path>[#subpath]`. MCP: tools named `mcp__<server>__<tool>` (docs mcp/overview.md); permission patterns `mcp__server__tool`, `mcp__server__*`, `mcp__*`. Devin imports MCP servers/rules/skills also from Cursor, Windsurf, Claude Code, Copilot, Codex, Kiro, OpenCode, Zed configs (`read_config_from`). MCP files: `~/.config/devin/mcp_config.json`, `.devin/mcp_config.json`, `.devin/mcp_config.local.json`. clientInfo, protocol version, timeouts, env names: unknown [U]; docs show no tool-call timeout setting (only a connection note). Plugin MCP servers "start with the session".
Env: for Agent Plugins layout stdio servers get `PLUGIN_ROOT` and `PLUGIN_DATA` env; for others no documented plugin env.

## 5. Native subagent schema (docs only; no bundle available)
Source: docs.devin.ai/cli/subagents.md.
- Tools: `run_subagent` and `read_subagent` (removed when config `subagents_enabled: false`, also inside subagents unless a custom profile sets `max-nesting`). Exact JSON schema NOT published [U]. Documented facts: `run_subagent` "takes a *profile*, not a model" (so no model param); it takes a profile (built-in `subagent_explore` read-only, `subagent_general` full tools, same model as parent; custom profiles from `.devin/agents/<name>.md`, `.agents/agents/`, `~/.config/devin/agents/`, plugin `agents/` as `<plugin>:<name>`), a prompt, and a foreground/background choice. Probable params: profile, title/description, prompt, run_in_background [U].
- Custom profile frontmatter: `name`, `description`, `model`, `allowed-tools` (alias `tools`), `max-nesting`.
- Foreground: parent pauses; background: parallel, parent notified on completion, unapproved tools auto-denied (headless background subagents can only use pre-approved tools, e.g. MCP tools need allow rules like `mcp__subharness__*` in permissions).
- `read_subagent`: reads a (background/finished) subagent's result [U exact params]. Resume: completed/failed/cancelled subagents can be resumed with a new prompt, resumed ones always run foreground. Cancel: UI only (panel `x`, Ctrl+C) - no cancel tool documented. Ctrl+B backgrounds a running foreground subagent.
- Model choice: `agent.subagent_model` in `~/.config/devin/config.json`, or `model:` in the profile; org policy can disable subagents (setting None).
- Result shape: parent reads the subagent result and summarizes [doc]. Companion list/send tools: none documented.

## Needed to finish
Allow cli.devin.ai (+ static.devin.ai); a Devin login is probably required to start a session (docs: Devin Auth) - then run probe: `devin plugins install /tmp/hx/devin/plugin`, `devin mcp list`, headless prompt.

---
# DELTA (retry, 2026-12-04): CLI installed; login wall blocks plugin install and MCP probe

## Install: PASS
`curl -fsSL https://cli.devin.ai/install.sh | bash` (script fetched, run with env -i, HOME=/tmp/hx/devin/home): downloads from static.devin.ai/cli (no other host). Installed `devin 3000.16.16 (37875ab7ce1e)`, 269 MB Rust binary, to ~/.local/share/devin/cli/_versions/3000.16.16/bin/devin. The installer then starts an interactive login and exits "Error: Login canceled" (install itself done). Commands: auth, mcp, models, doctor, rules, skills, plugins, acp, daemon, migrate, sandbox, `-p/--print`, `--config`.

## Plugin install: BLOCKED by auth
`devin plugins install|list|info` -> "Error: You must be logged in to manage plugins. Run `devin auth login` first." Manifest choice and var expansion not observable. Binary strings: manifest search order includes `.devin-plugin/plugin.json`, `.claude-plugin/plugin.json`, root `plugin.json`, `.grok-plugin/`, `.github/plugin/`; substitution tokens present: `${CLAUDE_PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_DATA}`, `${PLUGIN_ROOT}`, `${PLUGIN_DATA}`, `${COPILOT_PLUGIN_DATA}`, `${GROK_PLUGIN_ROOT/DATA}`. So CLAUDE_PLUGIN_DATA is probably expanded too (corrects earlier doc-derived guess) [U, not run]. Agent Plugins manifests with a version other than 1.0.0/1.1.0 are rejected.

## MCP probe: BLOCKED by auth
`devin mcp list/get` work offline against a project `.devin/mcp_config.json` (lists server, redacts env values) but do not connect. `devin doctor` runs unauthenticated (no MCP check). `devin -p -- hi` -> "Login canceled"; shim never started, no probe.log. clientInfo, protocol version, env names: unknown. clientInfo name probably contains `devin-cli` (string present in binary) [U].

## Native subagent schema (from binary strings, toolbox-core/src/tools/subagent.rs)
`run_subagent` params: `title` (string, "A short, human-readable title for this subagent."), `prompt` ("The task or prompt to give the subagent. Be specific and detailed."), `profile` ("The id of the profile to use for this subagent."; ids subagent_explore, subagent_general, custom), `is_background` (bool, "If true, runs in the background and returns its ID immediately... woken up with the result"), `resume` (string agent id: "your prompt will be sent to that agent" using its transcript). Required set not recoverable from strings (prompt/title/profile likely) [U]. No model param. Result: "Background subagent started" + agent_id; failure "Subagent failed to start".
`read_subagent` params: `agent_id` ("The ID of the background subagent to read output from."), `block` (bool, "block until the subagent finishes or the timeout expires"), `timeout` (seconds, "Defaults to 30, capped at 600"). Tool never interrupts the subagent. Completion arrives as notification `[Background subagent with agent_id=... completed]`. Foreground: at most one at a time. Also `provide_structured_output` (output | output_file) for structured subagents. No stop/list/send tool. Strings saved: /tmp/hx/devin/strings.txt.
MCP naming: `mcp__<server>__<tool>`, `mcp__*` pattern. No tool-call timeout string found.

## Maintainer
Needs a Devin account login (`devin auth login`) to test plugin install and MCP; no anonymous mode found.
