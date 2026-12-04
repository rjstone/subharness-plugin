# Grok Build report (2026-12-04)

This covers the Grok Build Terminal UI (`grok`), xAI's own CLI from before the Cursor merger. The
Grok Build Agents Window is a different product: the Cursor desktop app renamed. It reads Agent
Plugins and `.cursor-plugin/` plugins (also from `~/.cursor/plugins/local`), does not expand
`${PLUGIN_ROOT}`/`${PLUGIN_DATA}`, and keeps the legacy `cursor-agent` CLI; cursor.com's docs now
redirect to docs.grok.com. The TUI's `grok worker` runs a Cursor private worker. The TUI is open
source (`xai-org/grok-build`). Tested: `@xai-official/grok` 1.0.100 (a43f92cc35ed) from npm, Linux
x64. The `x.ai/cli/install.sh` route was refused by the sandbox network policy; npm works.

## Status
- Install of harness: PASS (`npm install -g @xai-official/grok`; `grok --version` 1.0.100).
- Plugin: PASS. `grok plugin validate .` "Plugin manifest is valid" (reads `.claude-plugin/plugin.json`;
  `.grok-plugin/plugin.json` also recognised). `grok plugin install <local path> --trust` installs
  (`--trust` is required for local paths). No new generator output needed.
- MCP: PASS. A headless run with no login (below) started the plugin's server from `.mcp.json`:
  handshake succeeded in 84 ms, `tool_count=6`, generic shape (`subharness__agent`, `__send_message`,
  `__wait`, `__stop`, `__list`, `__models`).
- Grok shape, live: after `d7c3bc0`, the same headless run registered `subharness__spawn_subagent`,
  `subharness__get_command_or_subagent_output`, `subharness__kill_command_or_subagent` and
  `subharness__models` (detected through the `grok-shell-` prefix, no client type set).
- Local plugins: the TUI also loads `~/.grok/plugins/<name>` and a project's `.grok/plugins/<name>`
  without installing. A symlink to a clone there works and is live (tested: discovered as
  `scope=user root=~/.grok/plugins/subharness`, grok shape, 4 tools). Use it for development.
- Quirk: a local-path install is a copy. `grok plugin update` reports "local symlink, already live"
  but keeps the old files; `grok plugin uninstall subharness --confirm` and a fresh install pick up
  changes.
- No-login headless run: `GROK_MODELS_BASE_URL=<openai-compatible base>/v1 XAI_API_KEY=<any>
  grok -p "hi" -m <model> --always-approve --output-format json [--debug-file <f>]`. Grok calls
  `GET {base}/models`, `POST {base}/responses` (session title) and `POST {base}/chat/completions`.
  `GROK_DISABLE_AUTOUPDATER=1` for containers.

## Detection
- `clientInfo.name` is `grok-shell-<server name>` (`xai-grok-mcp/src/servers.rs`,
  `make_client_info`: `format!("grok-shell-{server_name}")`), so `grok-shell-subharness` for the
  plugin, and `grok-shell-<whatever the user named it>` for a hand-added server: match the prefix.
- Plugin hooks get `GROK_PLUGIN_ROOT`, `CLAUDE_PLUGIN_ROOT`, `GROK_PLUGIN_DATA`
  (`plugins/hooks_adapter.rs`); MCP children were not checked for them. Not needed: the prefix is
  hard-coded.

## MCP facts
- Plugin `.mcp.json`; `${CLAUDE_PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_DATA}`, `${GROK_PLUGIN_ROOT}`,
  `${GROK_PLUGIN_DATA}` expand. Also reads `~/.claude.json`, `~/.cursor/mcp.json`, `.cursor/mcp.json`,
  project `.mcp.json`.
- Tool names: `<server>__<tool>`. MCP tools are deferred: the model sees `search_tool{query, limit}`
  and `use_tool{tool_name, tool_input}`, not the MCP tools themselves.
- Handshake timeout 30 s (debug log `timeout_sec=30`).

## Native subagent tools (model-facing, captured from the request; full JSON in grok-native-tools.json)
- `spawn_subagent{prompt (req), description (req, 3-5 words), background (bool, default true),
  isolation ("none" | "worktree" | null), resume_from (subagent_id | null), cwd (string | null; exclusive
  with isolation worktree; ignored with resume_from), model (string | null; not with resume_from)}`.
  Background returns a `subagent_id` at once; foreground returns the final message and
  `subagent_id`, and stops waiting after 10 minutes (the subagent keeps running). No agent-type
  parameter ("put the role in the prompt"). `resume_from` starts a new subagent from a finished one's
  transcript, with a new id.
- `get_command_or_subagent_output{task_ids: string[] (default []), timeout_ms (int | null, 0..3600000;
  omitted or 0 = return at once)}`: output and status of background commands, monitors and
  subagents; waits for all.
- `kill_command_or_subagent{task_id (req)}`: stops a command, monitor or subagent.
- `send_subagent_message{subagent_id, text, delivery: steer (default) | queue | ...}` exists in the
  source but was not in the default toolset.
- Claude names alias to these (`xai-grok-tools/src/types/claude_alias.rs`): `Agent`/`Task` ->
  `spawn_subagent`, `TaskOutput` -> `get_command_or_subagent_output`, `TaskStop` ->
  `kill_command_or_subagent`.
