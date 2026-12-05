# Google Antigravity report (2026-12-04)

## Status
- Generator: `harnesses.antigravity=true`: `node scripts/build.ts` wrote 2 files (`.antigravity-plugin/plugin.json`, `mcp_config.json`), `--check` ok (11 files). No errors. Manifest has `$schema https://antigravity.google/schemas/v1/plugin.json`, name `subharness`, `logo assets/icon.png`. `mcp_config.json` uses `${PLUGIN_ROOT}`/`${PLUGIN_DATA}` (both expanded by Antigravity: docs build-plugins "Variables").
- Harness install: BLOCKED. `curl -fsSL https://antigravity.google/cli/install.sh | bash` (script fetched OK) then calls
  `https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json` -> proxy 403 (CONNECT tunnel failed). **Blocked host: antigravity-cli-auto-updater-974169037036.us-central1.run.app** (binary download host is probably the same, unconfirmed).
  No npm package for `agy` (`@google/antigravity` 404). The Python SDK installs: `pip download google-antigravity` -> 0.1.24 wheel (43 MB, bundles Go binary `google/antigravity/bin/localharness`, same engine as agy: strings show `third_party/oneharness/internal/tools/invoke_subagent.go`).
- `agy plugin install/validate`: NOT RUN. I tried to run the SDK with the shim MCP server (dummy key); the sandbox auto-mode classifier denied the command, so I stopped. No probe.log, clientInfo unverified.
- Docs read (llms.txt works; `.md` suffix works): /docs/plugins, /docs/build-plugins, /docs/subagents, /docs/mcp, /docs/install, /docs/cli/headless saved as /tmp/hx/antigravity/doc-*.md.

## Install commands (docs)
`agy plugin install <local-path|https://github.com/<o>/<r>|name@antigravity-plugins-official>`; `agy plugin validate --strict <dir>` (name `^[a-z0-9]+(-[a-z0-9]+)*$`); in TUI `/plugin install <path>`; manual: drop dir into plugin folders (`~/.gemini/config/plugins/<name>`). Manifest at `plugin.json` or `.antigravity-plugin/plugin.json` (the latter for multi-provider repos, matches our output). CLI-installed plugins with required config variables stay disabled until configured.

## Native subagent tools (source: localharness strings, docs/subagents)
All subagent work is async. Parent is auto-notified when a subagent messages; "no need to poll". Idle subagent re-wakes on message; killed is permanent. Max nesting depth 10.
1. `invoke_subagent` (alias deprecated `start_subagent`). Args (Go reflect struct tags):
```json
{"Subagents":{"required":true,"type":"array","description":"Array of subagents to invoke. Each entry specifies a separate subagent to launch concurrently.","items":{"TypeName":"string required: Type name of the subagent to invoke.","Role":"string required: A 2-5 word description of the subagent's role (job title, e.g. 'Codebase Researcher').","Prompt":"string required: A clear, actionable task description for the subagent...","Workspace":"string optional enum inherit(default)|branch|share: same workspace / isolated branched clone / shared repo dir like git worktree"}}}
```
   (SubagentEntry may have more fields; only those four strings were found [U].) Built-in TypeNames: `research`, `browser`, `self` (clone of caller), plus custom `.agents/agents/<name>.md` or `~/.gemini/config/agents/` or plugin `agents/` with frontmatter name, description, tools[], mainAgent, subagent, model(inherit|flash|pro; model-tier enum, flash_lite also seen in repo notes), commandExecutionPolicy(off|auto|eager|sandbox), mcpServers, skills/plugins.
   Result: returns conversation ID(s) per subagent immediately; text "The subagent will send you a message when it has completed its task or requires guidance. There is no need to poll for its response." and "View the conversation log ... use send_message with the conversation_id".
2. `send_message`: `{"Recipient":"string required minLength1: Conversation ID of the agent to message, or '@children' to broadcast to all active direct subagents.","Message":"string required minLength1"}`.
3. `manage_subagents`: `{"Action":"required enum list|kill|kill_all (newer build also list_peers)","ConversationIds":"string[] optional (required for kill)"}`. Description: "Manage the direct subagents of this conversation. 'list' reports each one's conversationId ... and live state. Killing a subagent also kills its descendants and deletes their branched workspaces; logs and artifacts are preserved." List entry fields: conversationId, role, type name, transcript (absolute URI).
4. `define_subagent` (transient): `{name (required), description (required), system_prompt (required), enable_mcp_tools?, enable_write_tools?, enable_subagent_tools?}`.
5. Waiting: timer/cron tool with `Prompt`, `DurationSeconds`, `TimerCondition` ('never'|'any'|sender id) wakes agent; no explicit wait tool.
Model choice per subagent is a tier (inherit/flash/pro) in frontmatter, not an `invoke_subagent` param [U].

## MCP facts (docs/mcp)
- Plugin MCP servers are namespaced `<pluginName>_<server>` (here `subharness_subharness`); server name regex `^[a-zA-Z0-9_-]+$`.
- Tools are LAZY by default: schemas written to `~/.gemini/antigravity-cli/mcp/<server>/<tool>.json`; model calls built-in `call_mcp_tool{ServerName,ToolName,Arguments}` after reading the file. With `"tools": {"<tool>": {"eager": true}}` per server in mcp_config.json it sees `mcp_<serverName>_<toolName>` directly. Consider emitting eager for our tools.
- Timeout: connect+list 300 s, each tool call 180 s default; `timeoutSeconds` per server (negative = off); error "MCP tool call to server X timed out after 3m0s". Progress-notification extension: not documented [U].
- JSON Schema rejects/strips: not documented [U] (Gemini API function-declaration subset likely; avoid `$ref`/`anyOf`-heavy schemas) [U].
- clientInfo.name: unknown, not probed [U]. Env names added: PLUGIN_ROOT, PLUGIN_DATA (documented).

## Maintainer actions
Allowlist `antigravity-cli-auto-updater-974169037036.us-central1.run.app` (check `[agent-proxy]` for the binary host after) and Google auth is needed for any model run (`agy` needs Google OAuth; no anonymous mode documented); plugin install/validate and MCP list may work without login [U].

## Delta after allowlist
- Installed: install.sh OK, `agy` 1.5.24 at /tmp/hx/antigravity/home/.local/bin. No other blocked host. (SDK localharness not run, per instruction.)
- `agy plugin install /tmp/hx/antigravity/plugin`: PASS ("skills 1 installed, mcpServers 1 installed", to ~/.gemini/config/plugins/subharness); `agy plugin list`: subharness enabled 0.1.0, 1 skill, 1 MCP server.
- `agy plugin validate --strict` on the copy with claude+antigravity on: FAIL, 2 warnings: `.mcp.json: never loaded: this is Claude Code's file name. Move the servers to mcp_config.json` and `AGENTS.md: never loaded: plugins load rules only from rules/`. With only the Antigravity files (a dir with .antigravity-plugin/plugin.json + mcp_config.json) it passes with no findings. Maintainer: strict validation of the full repo will warn about root .mcp.json and AGENTS.md; do not use --strict in CI there, or validate a trimmed copy.
- `agy mcp list`: "No MCP servers configured" (lists only user/workspace config, not plugin servers).
- Probe: `agy -p hi` -> OAuth prompt ("Authentication required", Google accounts URL, timed out after 60 s). MCP not started before login; no probe.log, clientInfo unverified. Needs Google login.
- Eager: plugin `mcp_config.json` accepts per-server `"tools": {"<tool>": {"eager": true}}` (same shape as the docs' user config) and `"timeoutSeconds": 600`: `agy plugin validate --strict --json` on such a plugin gave findings [] and mcpServers 1. Binary has `McpServerToolConfig.GetEager` and `GetForceAllToolsEager`. Example: `{"mcpServers":{"subharness":{"command":"node","args":["${PLUGIN_ROOT}/mcp/dist/server.js"],"env":{"SUBHARNESS_STATE_DIR":"${PLUGIN_DATA}"},"timeoutSeconds":600,"tools":{"agent":{"eager":true},"wait":{"eager":true}}}}}`. Actual runtime effect (names `mcp_subharness_subharness_agent`) not observed, only schema acceptance.
