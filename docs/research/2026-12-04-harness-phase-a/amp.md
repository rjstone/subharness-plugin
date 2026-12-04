# Amp report (2026-12-04)

## Versions / install
- npm `@sourcegraph/amp` is a RENAMED stub ("Renamed to @ampcode/cli") that pulls `@ampcode/cli` + `@ampcode/cli-linux-x64`; installed with `npm install --prefix /tmp/hx/amp/npm @sourcegraph/amp`, version `0.0.1796356840-gef8b1b`. bin: `npm/node_modules/.bin/amp`. No blocked hosts (curl to ampcode.com docs works).
## Generator
- No Amp output. build/--check OK (9 files, claude only). Needed: a plugin is ONE TypeScript file served from an http(s) URL ending `.ts`/`.js` (`amp plugins add <url>`; `@OWNER/NAME` expands to `https://ampcode.com/@OWNER/plugins/NAME.ts`;
  local paths and file:// rejected: "Plugin URL must end in .ts or .js: https://ampcode.com/tmp/..."). So the generator must emit `amp/subharness.ts` (`export default function (amp: PluginAPI)`, `amp.registerTool({name, description, inputSchema, execute})`
  that proxies to the Node MCP server or imports it, optional `export const description`), referenced by raw GitHub URL; MCP-only alternative: `amp mcp add subharness --env SUBHARNESS_STATE_DIR=... -- node <root>/mcp/dist/server.js` (settings key `amp.mcpServers`, `command/args/env`). Skills: `.agents/skills` or `.claude/skills`, or `amp.registerSkill`.
## Plugin install: BLOCKED (auth)
- `amp plugins add http://127.0.0.1:8765/subharness.ts` -> `Error: API request for notarizePluginSource failed: 401` (server-side notarization; needs `amp login`). `plugins list|show-agent-options` also 401. Not attempted: account login (device flow printed, ignored).
- Plugins can also be dropped into `.amp/plugins/*.ts` or `~/.config/amp/plugins/*.ts` but Amp loads them only with an authenticated session ("Failed to load global plugins ... 401").
## MCP probe: BLOCKED (auth)
- `amp mcp add subharness --env SUBHARNESS_STATE_DIR=/tmp/hx/amp/state -- node .../probe/shim.mjs` -> OK, written to `~/.config/amp/settings.json` under `amp.mcpServers`. `amp mcp list` shows it (plus "Could not load MCP servers from Amp account: 401").
- `amp mcp doctor`, `amp tools list`, `amp -x "..."` all start the login flow ("No API key found. Starting login flow ... device?user_code=...") and hang; shim never started, so no probe.log, no `clientInfo` (recorded as unknown; [U] likely an Amp-specific name).
- Needs: an Amp account/API key (maintainer) to finish: `amp login` or AMP_API_KEY; then `amp mcp doctor` and a probe run.
## Native subagent schema
Task tool runs on Amp's servers (no client-side schema in the binary; `tool.call` events don't fire for Task, `code_exec`, `tool_search`, `skill`, `read_thread`, `create_thread`, `painter`, `view_media`). Exact Task params NOT verified [U]; the bundle only shows a `subagent_type` arg name in a permissions arg list (strings near timeout_ms/oldString/newString/replace_all).
Documented behavior (ampcode.com/docs/markdown/models-and-subagents, /tools):
- Task: "carries out delegated work end to end and reports back"; same model and reasoning effort as the thread; own context; parallel allowed; read-only role skills (search, research repo, review, plan); returns a final summary. Main agent can give an existing Task subagent another task (steers it if still running).
- Companion tools (plugin docs `AgentToolSelection`, `CreateAgentConfig.tools`): `create_thread` (persistent child thread with `agent_mode`: low|medium|high|ultra, deprecated smart|deep|rush), `list_agent_modes`, `get_thread_status`, `send_thread_message`, `wait_for_threads`, `subagent_stop`, `update_thread`, `set_thread_status`, `Task`, `read_thread`. `Task` "does not accept a per-call agent mode". Plugin-side calling of subagent tools/`wait_for_threads` via `ctx.tools.call` is unsupported.
- Custom subagent (plugin): `amp.createAgent({name, model:'provider/model', instructions, tools:'all'|{include,add,exclude}, reasoningEffort, omitDefaultSystemPrompt, compactionThresholdTokens, features})` then `agent.run(request,{parentThreadID, timeoutMs})` -> `result.text`, exposed via `amp.registerTool`. `amp plugins show-agent-options [--json]` lists models/tool names (auth needed).
- Plugin tool def: `{name (^[a-zA-Z0-9_-]+$), defer?, title?, transcriptGroup?, description, inputSchema:{type:'object',properties,required}, execute(input,ctx)->PluginToolResult|void}`; `inputSchema` must be a static JSON literal in the file. Full API: /tmp/hx/amp/plugin-docs.md (from `amp plugins show-docs`).
## MCP naming
- Local MCP tools: `mcp__<server>__<tool>` (glob-matchable in tool selections); plugin tools `plugin__<plugin>__<tool>`. MCP tools are NOT sent to the model as individual tools: every agent gets `tool_search` + `code_exec`; MCP servers appear as deferred code modules, called as `module.function` (e.g. `github.issue_read`). Excluding both makes selected MCP tools direct. Plugin tools can set `defer:false` to be exposed directly. Consequence for subharness: the six tools won't look like native tools unless exposed as a plugin tool with `defer:false`.
- MCP call timeout and progress behavior: not found in docs/bundle [U]. (Only unrelated "request timed out after 10 seconds. Pass idleTimeout" strings.)
## Needs from maintainer
Amp account (login/API key) to install a plugin (notarization) and to run MCP probe; no network allowlist needs.
