# Kiro (kiro-cli 3.8.2) - Phase A report

Date: 2026-12-04. Work dir /tmp/hx/kiro (plugin copy in plugin/, CLI unzipped in x/kirocli, home in home/).

## 1. Generator
`agentPlugins: true` only (Kiro reads root `plugin.json` + `mcp.json`).
`node scripts/build.ts` -> "wrote 2 file(s), 11 generated files in total" (new: `plugin.json`, `mcp.json`); `--check` -> ok, rc=0.
mcp.json: `command node`, `args ["${PLUGIN_ROOT}/mcp/dist/server.js"]`, `env {SUBHARNESS_STATE_DIR: "${PLUGIN_DATA}"}`, `type: stdio`.
`plugin.json` carries `extensions["com.openai"]` (Codex block); harmless to Kiro as far as seen. Has `version`, `description`, `author`, `keywords` (Kiro docs require them).

## 2. Install the harness
Official installer host `cli.kiro.dev` is BLOCKED by the proxy (403, `curl -fsSL https://cli.kiro.dev/install`). `prod.download.cli.kiro.dev` also blocked. Docs' zip route works:
`curl -sSf https://desktop-release.q.us-east-1.amazonaws.com/latest/kirocli-x86_64-linux.zip -o kirocli.zip; unzip kirocli.zip` -> `kirocli/bin/kiro-cli` (single 218 MB ELF, glibc). `kiro-cli --version` = `kiro-cli 3.8.2` (BUILD-INFO: 2026-12-03). Ran from the unzipped folder, no install.sh.
Allowlist needed for the proper installer: cli.kiro.dev (and prod.download.cli.kiro.dev for rpm). The amazonaws host is reachable.

## 3. Install the plugin: PASS
`kiro-cli powers install /tmp/hx/kiro/plugin` -> `Installed power "subharness"` (rc 0). Re-install after uninstall also fine.
Effect: whole folder copied (including mcp/dist, .git) to `~/.kiro/powers/installed/subharness/`, `~/.kiro/powers/installed.json` = `{"installedPowers":[{"name":"subharness"}]}`. No MCP config file is written at install time, so MCP servers are resolved at session start from the installed folder's `mcp.json`.
Docs (kiro.dev/docs/powers/create.md): Kiro namespaces server names on install (`supabase-local` -> `power-supabase-supabase-local`), so our server would appear as `power-subharness-subharness` [doc]. `dev.kiro/INSTRUCTIONS.md` and `dev.kiro/steering/` are Kiro-only optional files.

## 4. MCP probe: BLOCKED (login required)
`kiro-cli mcp list` -> `error: You are not logged in, please log in with kiro-cli login`.
`kiro-cli chat --no-interactive "say hi"` -> `Not logged in. Set the KIRO_API_KEY environment variable or run kiro-cli login first.` No anonymous mode. probe.log never created (shim installed in the power copy at probe/shim.mjs).
Needs: a Kiro account (browser login: GitHub/Google/AWS Builder ID/IdC) or a `KIRO_API_KEY`. Not provided, so clientInfo, protocol version and env names are UNKNOWN [U].

Binary evidence (strings in the ELF):
- `${PLUGIN_ROOT}` / `${PLUGIN_DATA}`: neither string occurs anywhere in the binary. The only expansion regex found is `\$\{(?:env:)?([^}]+)\}` (generic env var, `${VAR}` or `${env:VAR}`), docs agree (`"${EXPANDED_VARIABLE}"` in mcp config). So `${PLUGIN_ROOT}` expands only if a variable of that name exists in kiro's own environment; most likely it is NOT expanded [U, untestable without login]. If it stays literal, the server path is broken. Mitigation idea: for Kiro emit `mcp.json` args that don't need a variable (relative `./mcp/dist/server.js` with `cwd` unspecified is not documented either) [U]. Needs a real login to settle.
- Server name `${PLUGIN_DATA}` unexpanded would hit `config.ts` `stateDir()`: it already ignores values containing `${` and falls back to `~/.local/state/subharness`. No fix needed.
- Env vars the CLI reads (names): KIRO_API_KEY, KIRO_CLI_ACP_CLIENT_NAME, KIRO_AGENT_CONFIG_DIR, KIRO_AGENT_ENGINE, KIRO_CLI_IS_CHILD_PROCESS, KIRO_DATA_DIR, KIRO_ENABLED_FEATURES, KIRO_CHAT_LOG_FILE. Whether it adds KIRO_* to MCP child env: unknown [U].
- MCP settings in binary: `mcp.initTimeout`, `mcp.noInteractiveTimeout` (headless: "MCP servers were still connecting after Nms; continuing without their tools"), per-server `timeout` / `timeoutMs` (connection timeout; docs mcp/configuration.md). Tool-call timeout: not found [U] (prior research says 120 s). Progress extends timeout: [U]. Binary contains `notifications/progress` (2 hits) so progress is at least understood.
- Tool naming to the model: `@server/tool` form in agent `tools` lists and in permission rules `{"capability":"mcp","match":["analytics/*"]}` (docs custom-agents/subagents.md). Wire name sent to the model: [U]. V3 loads MCP tools on demand (tool search): the model first sees a compact list (`tool_load` before `tool_call`; docs mcp/tool-search.md).

## 5. Native subagent schema
Kiro has several engines; tool names differ by engine (docs tools.md, subagents.md):
- CLI V3 (default interactive, "next generation"): built-in `invoke_sub_agent` (no category tag; selected by id/`@builtin`/`*`), per-agent entries `subagent/<name>` in an agent's `tools`, permission rule `{"capability":"subagent","match":["name"],"effect":"allow"}`. Its JSON schema is NOT in the binary (V3 runtime is a separate pinned binary downloaded at first run, `chat_cli::pinned_bin::materialize`) and docs give no schema: params [U].
- CLI 2.x / V2: `use_subagent` (config `toolsSettings.subagent` / `toolsSettings.agentCrew`: `availableAgents` globs, `trustedAgents`). Schema [U] (not in the V3-era binary; telemetry enum lists `use_subagent`).
- ACP engine inside this binary (crates/agent/src/agent/tools/agent_crew.rs): tools `agentCrew` and `sessionManagement`, exact schemas found verbatim:

```json
{"tool":"agent_crew (AgentCrew)","description":"Spawn and coordinate multiple AI agents in a pipeline (DAG). Each stage runs as a persistent session. Stages with no depends_on start immediately in parallel. MODES: background (not yet implemented), blocking (default: waits for all stages, returns consolidated results). LOOPS: loop_to on a stage; trigger = text in output; max_iterations = safety cap; the target stage re-runs with the triggering stage's feedback. Each stage becomes a session you can monitor via ctrl+g in the TUI.",
 "parameters":{"type":"object","required":["task","stages"],"properties":{
  "task":{"type":"string","description":"Overall task description"},
  "mode":{"type":"string","enum":["blocking"]},
  "stages":{"type":"array","items":{"type":"object","required":["name","role","prompt_template"],"properties":{
    "name":{"type":"string"},"role":{"type":"string"},
    "prompt_template":{"type":"string","description":"Task for this stage. Use {task} to reference the overall task."},
    "depends_on":{"type":"array","items":{"type":"string"}},
    "model":{"type":"string","description":"Optional model override for this stage"},
    "loop_to":{"type":"object","required":["target","max_iterations","trigger"],"properties":{"target":{"type":"string"},"max_iterations":{"type":"integer"},"trigger":{"type":"string"}}}}}}}}}
```
```json
{"tool":"session_management (sessionManagement)","description":"Manage persistent agent sessions for orchestration. Sessions are long-lived agents, unlike subagents which are ephemeral. COMMANDS: spawn_session, list_sessions, get_session_status, interrupt, inject_context, manage_group, revive_session. Worker results are consolidated and returned when the group completes; use get_session_status for one worker. Use use_subagent for one-off tasks.",
 "parameters":{"type":"object","required":["command"],"properties":{
  "command":{"type":"string","enum":["spawn_session","list_sessions","get_session_status","interrupt","inject_context","manage_group","revive_session"]},
  "agent_name":{"type":"string","description":"Agent config name for spawn_session"},
  "task":{"type":"string","description":"Initial task/prompt for spawn_session"},
  "model":{"type":"string"},"message":{"type":"string","description":"Message content for interrupt"},
  "filter":{"type":"string","enum":["active","idle","busy","terminated","all"]},
  "verbose":{"type":"boolean"},"context":{"type":"string","description":"Context content for inject_context"},
  "action":{"type":"string","enum":["create","add","remove","list"],"description":"Action for manage_group"},
  "group":{"type":"string"},"persistent":{"type":"boolean","description":"true: session stays alive after its task (default false: ephemeral worker)"}}}}
```
(`model` and `session_id`-like fields partly truncated in my extraction; `session_id`/`name` target field exists for get_session_status/interrupt/revive [U]).
Result shape: blocking crew returns consolidated stage results ("Pipeline completed: N stages finished", GroupResult with `loop_iterations_used`); subagent: text summary the subagent writes via a mandatory `summary` tool (docs: "Mandatory subagent tool for reporting task results back to the main agent").
Other facts (docs custom-agents/subagents.md): subagents run in parallel, parent waits for all (no background unless Workflows enabled: then a background workflow run you monitor under Workflows); no resume/stop/list tool for subagents; Ctrl+G monitor in TUI. Headless: V3 denies subagent approval prompts; V2 fails fast unless pre-approved. Agents in `.kiro/agents/`; subagent shares MCP servers with parent (so subharness tools are visible to subagents).
JSON Schema features rejected/stripped: [U].

## Blocked hosts / maintainer actions
- cli.kiro.dev, prod.download.cli.kiro.dev (installer, rpm repo) blocked.
- To finish the probe: a Kiro login or KIRO_API_KEY.
