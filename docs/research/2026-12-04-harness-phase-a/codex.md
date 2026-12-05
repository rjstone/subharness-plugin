# OpenAI Codex CLI 0.174.0 (npm @openai/codex)

Date 2026-12-04. Work dir /tmp/hx/codex (plugin copy: plugin/, HOME: home/, sources: src/, drive.py).

## 1. Generator
Switch: `harnesses.agentPlugins=true` (copilotExtras not needed). `node scripts/build.ts` -> "wrote 2 file(s)":
`plugin.json` (Agent Plugins 1.0 + `extensions["com.openai"].interface`) and `mcp.json`
(`${PLUGIN_ROOT}/mcp/dist/server.js`, env `SUBHARNESS_STATE_DIR=${PLUGIN_DATA}`). `--check` ok. No errors.
`{data}` is fine for Agent Plugins (`${PLUGIN_DATA}`), so no Gemini-style fix needed.

## 2. Install harness
`npm install -g --prefix /tmp/hx/npm-global @openai/codex @github/copilot` -> OK, no blocked host.
`codex --version` -> `codex-cli 0.174.0`. Native Rust binary (musl). Prints a harmless warning
"could not create PATH aliases ... Refusing to create helper binaries under temporary dir /tmp" when
CODEX_HOME is under /tmp.

## 3. Install plugin: PASS
Codex has no "install plugin from a bare directory": it needs a marketplace. The plugin repo itself works as a
local marketplace because Codex reads the legacy `.claude-plugin/marketplace.json` (source "./").
```
codex plugin marketplace add /tmp/hx/codex/plugin
  Added marketplace `subharness` from /tmp/hx/codex/plugin.
codex plugin add subharness@subharness
  Added plugin `subharness` from marketplace `subharness`.
  Installed plugin root: $CODEX_HOME/plugins/cache/subharness/subharness/0.1.0
codex plugin list      -> subharness@subharness  installed, enabled  0.1.0
codex mcp list         -> subharness  node  <root>/mcp/dist/server.js  Env PLUGIN_DATA,PLUGIN_ROOT,SUBHARNESS_STATE_DIR  enabled  Auth Unsupported
```
The plugin is COPIED into `plugins/cache/<marketplace>/<plugin>/<version>/` (rebuild => `plugin remove` + `plugin add`).
config.toml gets `[marketplaces.subharness]` and `[plugins."subharness@subharness"] enabled = true`.
`codex mcp list` does NOT start the server. `plugin list` shows the source dir.

## 4. Probe: PASS (no login needed)
`codex exec` needs auth, but the app-server JSON-RPC (`codex app-server`, stdio) starts plugin MCP servers
without auth: send `initialize`, `initialized`, then `mcpServerStatus/list` (drive.py). Result lists all 6 tools
(serverInfo subharness 0.1.0, capabilities tools.listChanged). probe.log (trimmed, whole file at codex/probe.log):
```
START argv=[]
ENVNAMES HOME,LANG,NODE_EXTRA_CA_CERTS,PATH,PLUGIN_DATA,PLUGIN_ROOT,REQUESTS_CA_BUNDLE,SSL_CERT_FILE,SUBHARNESS_STATE_DIR,TERM
IN  {"jsonrpc":"2.0","id":0,"method":"server/discover","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientInfo":{"name":"codex-mcp-client","title":"Codex","version":"0.174.0"},"io.modelcontextprotocol/clientCapabilities":{"elicitation":{"form":{},"url":{}}}}}}
OUT {"error":{"code":-32601,"message":"Method not found"},"id":0}
IN  {"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{"elicitation":{"form":{},"url":{}}},"clientInfo":{"name":"codex-mcp-client","title":"Codex","version":"0.174.0"}}}
OUT {"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{"listChanged":true}},"serverInfo":{"name":"subharness","version":"0.1.0"}},"id":1}
IN  notifications/initialized
IN  {"method":"tools/list","params":{"_meta":{"progressToken":0}}}   -> 6 tools
IN  resources/list, resources/templates/list -> -32601 (server has none; harmless)
```
- **clientInfo**: `{"name":"codex-mcp-client","title":"Codex","version":"0.174.0"}`; protocol `2025-06-18`.
  Codex FIRST sends `server/discover` (draft protocol 2026-07-28 probe); our server answers -32601 and Codex falls back. OK.
  Source: codex-rs/codex-mcp/src/rmcp_client.rs line ~1497 `Implementation::new("codex-mcp-client", CARGO_PKG_VERSION).with_title("Codex")`.
- Env names added by the harness: `PLUGIN_ROOT`, `PLUGIN_DATA` only (also resolves `${PLUGIN_ROOT}` in args). No `CODEX_*` names
  in the MCP child env (it runs with a scrubbed env: only HOME, LANG, PATH, TERM + proxy/CA names that I passed).
  So env markers for Codex: **PLUGIN_ROOT/PLUGIN_DATA are NOT unique** (Copilot sets them too); use clientInfo.name `codex-mcp-client`.
- Model-visible tool descriptions get a suffix appended: "This tool is part of plugin `subharness`." (seen in mcpServerStatus/list).
- progressToken: Codex sends `_meta.progressToken` on tools/list (counter), not verified for tools/call.

## 5. Native subagent schema (source: codex-rs/core/src/tools/handlers/multi_agents_spec.rs @ rust-v0.174.0, fetched from raw.githubusercontent.com; features from `codex features list`)
Feature flags: `multi_agent` (deprecated, **true**) = V1 namespace; `multi_agent_v2` (stable, **false by default**) = V2 flat tools.
Spawn is gated by prompt policy: description says "Do not spawn sub-agents unless the user or AGENTS.md/skill instructions explicitly ask".

### V1 (default). Tools live in namespace `multi_agent_v1` ("Tools for spawning and managing sub-agents.")
| tool | params (required*) | result |
|---|---|---|
| `spawn_agent` | `message` string (plain-text task; either message or items), `items` array of {type,text,image_url,audio_url,path,name}, `agent_type` string, `fork_context` boolean, `model` string, `reasoning_effort` string, (`service_tier` string when exposed). No required; additionalProperties false | `{agent_id: string, nickname: string|null}` |
| `send_input` | `target`* (agent id), `message`, `items`, `interrupt` boolean | `{submission_id}` |
| `resume_agent` | `id`* | `{status}` |
| `wait_agent` | `targets`* string[], `timeout_ms` number (default 30000, min/max from config) | `{status: {<id>: status}, timed_out: bool}` |
| `close_agent` | `target`* | `{previous_status}` |
status = one of "pending_init","running","interrupted","shutdown","not_found" | {completed: string|null} | {errored: string}.
Descriptions (verbatim): spawn: "Spawn a sub-agent for a well-scoped task. Returns the spawned agent id plus the user-facing nickname when available."; wait: "Wait for agents to reach a final status. Completed statuses may include the agent's final message. Returns empty status when timed out."; close: "Close an agent and any open descendants when they are no longer needed, and return the target agent's previous status..."; send_input: "Send a message to an existing agent. Use interrupt=true to redirect work immediately."

### V2 (`multi_agent_v2`), flat functions
| tool | params | result |
|---|---|---|
| `spawn_agent` | `task_name`* (lowercase letters, digits, underscores), `message`* (initial task), `agent_type`, `fork_turns` ("all" default | "none"), `model`, `reasoning_effort` (model/effort only if overrides exposed; `service_tier` optional) | `{task_name, nickname|null}` |
| `send_message` | `target`* (relative or canonical task name), `message`* | none; "Does not trigger a new turn" |
| `followup_task` | `target`* (agent id or canonical task name), `message`* | none; "trigger a turn if it is idle" |
| `wait_agent` | `timeout_ms` only (no targets: waits for any mailbox update) | `{message, timed_out}`; does not return content, final answers arrive as notifications |
| `list_agents` | `path_prefix` | `{agents:[{agent_name, agent_status}]}` |
| `stop_agent` | `target`* | none |
| `interrupt_agent` | `target`* | `{previous_status}` |
(v2 has no close_agent; canonical names are `/root/<task_name>`.) Spawn description starts "Spawns an agent to work on the specified task. If your current task is `/root/task1` and you spawn_agent with task_name "task_3" ..." and says final answer is provided when it finishes.
Model override: only models in the catalog; guidance "Do not set the `model` field unless the user explicitly asks". Provider is inherited from the parent (no provider param).
Wait default timeout 30000 ms (multi_agents_common.rs `DEFAULT_WAIT_TIMEOUT_MS`).

### MCP behaviour
- Model-visible name: `mcp__<server>__<tool>` (prefix `mcp__` historical, may be omitted per `non_prefixed_mcp_tool_servers`); chars outside [A-Za-z0-9_] -> `_`; max 128 bytes (`MAX_TOOL_NAME_LENGTH`), longer names are hashed/truncated; duplicates deduped (codex-mcp/src/tools.rs). Doc line in binary: "Plugin-provided MCP tools keep standard MCP identifiers such as `mcp__server__tool`".
- Schema handling (codex-rs/tools/src/json_schema.rs): `const` -> single-value `enum`; boolean schemas -> `{type:string}`; missing types filled; **schemas over 5000 bytes have all `description` fields stripped** (`DEFAULT_COMPACT_TOOL_SCHEMA_BYTES = 5_000`); keeps anyOf/oneOf/allOf/$ref/$defs. Singleton `null` type is rejected. Our schemas use draft-07 `$schema`: accepted in the run.
- Timeouts: `tool_timeout_sec` default **300 s** (`DEFAULT_TOOL_TIMEOUT`), `startup_timeout_sec` default 30 s (codex-mcp/src/rmcp_client.rs). Progress: no handling found in source [U] (earlier note "logged only").

## Blocked / needs
Nothing blocked for install and probe. A real model run needs ChatGPT login or OPENAI_API_KEY (not done).
Network: raw.githubusercontent.com reachable (used for source), api.github.com not.
