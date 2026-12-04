# Cursor report (2026-12-04)

## Status
- Generator: `harnesses.cursor=true` in /tmp/hx/cursor/plugin: `node scripts/build.ts` wrote 1 file (`.cursor-plugin/plugin.json`), `--check` ok (10 generated files). No errors.
  `.cursor-plugin/plugin.json` has `"mcpServers": "./.mcp.json"`, `logo: assets/icon.png`. `.mcp.json` is the Claude one (`${CLAUDE_PLUGIN_ROOT}`, `SUBHARNESS_STATE_DIR=${CLAUDE_PLUGIN_DATA}`).
- Install of harness: BLOCKED. `curl -fsSL https://cursor.com/install` works (script fetched), but it downloads
  `https://downloads.cursor.com/lab/2026.12.02-8b70b6c/linux/x64/agent-cli-package.tar.gz` -> proxy `CONNECT tunnel failed, response 403`. **Blocked host: downloads.cursor.com.**
  npm has no official cursor-agent CLI (`cursor-agent` 1.0.3 on npm is unverified third party, not used; `@cursor/agent` 404).
- Plugin install / MCP probe: NOT RUN (no CLI). Local install would be copy to `~/.cursor/plugins/local/subharness`.
- No probe.log, so clientInfo is unverified.

## Docs finding
`cursor.com/docs/*` now 308-redirects to `docs.grok.com/build/agents-window/*` ("Grok Build"; text says Cursor CLI `cursor-agent` is "legacy", `.cursor/` dirs still read). Cursor SDK `@cursor/sdk` 1.5.4 (npm, public, 23 MB) is installable; I read it in /tmp/hx/cursor/sdk/x/package.
Docs fetched: subagents.md, reference/plugins.md, mcp.md (saved in /tmp/hx/cursor/).

## Native subagent schema
Tool name: `Task` (SDK tool-call type `"task"`, proto `TaskArgs`). Source: `@cursor/sdk` dist/esm/vendor/cursor-sdk-shared/tool-call-types.d.ts and dist/esm/890.js.
Args (SDK/proto; the model-facing JSON schema is server-side and not in the SDK):
```json
{"TaskArgs":{"description":"string(required)","prompt":"string(required)","subagent_type":"message {kind:string,name?:string}; proto enum SubagentType: unspecified,computer_use,custom,explore,media_review,bash,browser_use,shell,vm_setup_helper,debug,cursor_guide,watch_video,computer_use_v2","model":"string?","resume":"string? (agent id to resume)","agent_id":"string?","attachments":"string[]?","mode":"enum unspecified|agent|plan","responding_to_message_ids":"string[]?","environment":"msg","machine":"msg?"}}
```
Result (`TaskSuccess`): `agentId?, isBackground:boolean, durationMs?, resultSuffix?, backgroundReason: unspecified|agentRequest|userRequest|queuedFollowUp, transcriptPath?, conversationSteps?`.
Docs (subagents.md): foreground blocks and returns final message; background returns immediately; "Each subagent execution returns an agent ID. Pass this ID to resume"; parallel = several Task calls in one message; `/name` explicit invoke; descriptions shown "in Task tool hints"; isolation via worktree ("each in its own environment").
Custom agents `.cursor/agents/*.md` (also `.claude/`, `.grok/`; `~/.cursor/agents/`) frontmatter: `name`, `description`, `model` (`inherit` | id, optionally `id[opt=val,...]` e.g. `claude-opus-5[effort=high]`), `readonly` (bool), `is_background` (bool). Built-ins: explore (read/list/search only), browser (docs name two: Explore, Browser).
Companion tools: none documented (no wait/stop/list/send). Resume is via the `resume` arg. [U] model-visible param names `run_in_background`, `readonly`, `subagent_type` enum `generalPurpose|explore|shell|...` come from memory of the Cursor IDE; not confirmed here.

## MCP facts
- Plugin MCP: plugin.json `mcpServers` (path/inline/array) or default `mcp.json`; Cursor expands only `${CURSOR_PLUGIN_ROOT}` and `${CLAUDE_PLUGIN_ROOT}` (reference/plugins.md line ~374), NOT `${PLUGIN_ROOT}`/`${PLUGIN_DATA}`/`${CLAUDE_PLUGIN_DATA}`. So `SUBHARNESS_STATE_DIR` arrives as the literal `${CLAUDE_PLUGIN_DATA}`; `mcp/src/config.ts` stateDir() treats a value containing `${` as unset and falls back to `$XDG_STATE_HOME/subharness` or `~/.local/state/subharness`. Works, no fix needed (state is not per-plugin-data).
- Project `mcp.json` interpolation: `${env:NAME}`, `${userHome}`, `${workspaceFolder}`, `${workspaceFolderBasename}`, `${pathSeparator}`, `${/}`; `envFile` for stdio.
- Tool naming to model, JSON Schema limits, MCP call timeout, progress extension: not documented in fetched docs [U]. SDK has permission strings `mcp__<server>__<tool>` and McpToolCall {server_identifier, server_name, tool_name}; Cursor's model-facing tool is a generic call-MCP tool (server + toolName + args) [U].
- clientInfo.name: SDK's own remote-MCP default is `{name:"cursor",version:"1.0.0"}` (dist/esm, const mI). cursor-agent's stdio value is unverified [U]; likely `cursor` or `cursor-vscode`.
- Env markers possibly useful for detection (names in SDK bundle, whether passed to MCP children unverified): `CURSOR_AGENT`, `CURSOR_CONVERSATION_ID`, `CURSOR_PROJECT_DIR`, `CURSOR_PLUGIN_ROOT`.

## Maintainer actions
Allowlist `downloads.cursor.com` (and likely `api2.cursor.sh`/auth hosts for any run), then rerun steps 2-4; or let me test `@cursor/sdk` with a Cursor API key (needs account).

## Delta after allowlist (downloads.cursor.com now open)
- Installed: official installer OK; `agent`/`cursor-agent` 2026.12.02-8b70b6c in /tmp/hx/cursor/home/.local/bin. No other blocked host.
- Plugin: no `cursor-agent plugin install`; `agent plugin` has only `marketplace`. Copied the plugin to `~/.cursor/plugins/local/subharness` (minimal HOME) and also passed `--plugin-dir` (flag exists). `agent mcp list` (commands: login, list, list-tools, enable, disable) only reads `.cursor/mcp.json`/`~/.cursor/mcp.json`: "No MCP servers configured" even with the plugin present, so plugin MCP is not shown without a session.
- Probe: `agent -p hi --plugin-dir ... --approve-mcps` -> "Authentication required. Please run 'agent login' first, or set CURSOR_API_KEY". `agent status`: Not logged in. MCP is never started before auth; no probe.log. clientInfo still unverified. Needs CURSOR_API_KEY or login.

## Desktop app (Grok Build Agents Window), 2026-12-04
- apt package `cursor` 3.32.25 (`downloads.cursor.com/aptrepo`). `cursor agent` / `grok-build agent`
  only route to the legacy `cursor-agent` CLI (login required). Electron app run headless:
  `xvfb-run /usr/share/cursor/cursor --no-sandbox --user-data-dir <dir> <project>` (the `cursor`
  launcher detaches, so call the binary directly). No login.
- Plugin in `~/.cursor/plugins/local/subharness` (plain copy): `loadUserLocalPlugin subharness
  loaded`; MCP server id `plugin-subharness-subharness`.
- Without network access to `api2/3/4.cursor.sh`, every MCP server (a trivial control too) fails with
  `MCP IPC timeout: mcp.runCommand.mcp.createClient exceeded 10000ms`. With them allowed, the control
  got `initialize` and `tools/list`; subharness's first try said `[unauthenticated]`, the retry started.
- `.cursor-plugin/` wins over the root Agent Plugins `plugin.json`: the server ran as
  `node <plugin>/mcp/dist/server.js` with `SUBHARNESS_STATE_DIR=${CLAUDE_PLUGIN_DATA}` (literal, from
  `.mcp.json`).
- `clientInfo` = `{"name":"cursor-vscode","version":"1.0.0"}`, protocol 2025-11-25, with elicitation,
  roots and the MCP Apps extension.
- Logs: `<user-data-dir>/logs/<date>/window1/mcp-server-<id>.workbench.log`, `mcpprocess.log`.
