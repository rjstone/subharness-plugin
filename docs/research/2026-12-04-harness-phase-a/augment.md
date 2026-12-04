# Augment Auggie 1.2.3 - Phase A report

Date: 2026-12-04. Work dir /tmp/hx/augment (plugin/, cli/, home/).

## 1. Generator
Augment reads `.claude-plugin/` (switch `claude`, already on). No `agentPlugins`. `node scripts/build.ts` / `--check` -> ok (9 generated files; after shim edit: wrote 1 file = `.mcp.json`).
`.mcp.json` uses `${CLAUDE_PLUGIN_ROOT}` and `SUBHARNESS_STATE_DIR=${CLAUDE_PLUGIN_DATA}`.
Augment has NO plugin data variable (see 4), so `${CLAUDE_PLUGIN_DATA}` stays literal. `mcp/src/config.ts stateDir()` already ignores values containing `${` and falls back to `~/.local/state/subharness`: no fix needed.

## 2. Install the harness
`npm install --prefix /tmp/hx/augment/cli @augmentcode/auggie` OK -> `auggie --version` 1.2.3 (commit 87eb934e, built 2026-11-25). Auggie 1.x is a rewrite on the pi coding agent. npm registry reachable. No blocked hosts.

## 3. Install the plugin: PASS (with caveats)
- `auggie plugin marketplace add /tmp/hx/augment/plugin` -> `Error: Invalid repository: ... Expected owner/repo, a Git URL (HTTPS/SSH/file), or a github.com URL.` (plain paths rejected; the only `plugin` subcommand is `marketplace add`).
- Commit the copy (local only), then `auggie plugin marketplace add file:///tmp/hx/augment/plugin` -> `Marketplace 'subharness' installed successfully!` (clones HEAD, so uncommitted edits are NOT picked up; copies repo to `~/.augment/plugins/marketplaces/subharness/`).
- Adding the marketplace does not enable the plugin. Enabling is `settings.json` `{"enabledPlugins":{"subharness@subharness":true}}` (id = `<plugin>@<marketplace>`; there is also a `/plugin` TUI page, and `--plugin-dir <path>` loads a local marketplace dir for one run). With it set, rpc `get_commands` lists `skill:subharness`: the skill loads.
- Not confirmed: plugin-contributed `.mcp.json` servers did NOT start in my headless rpc runs (enabledPlugins set, or `--plugin-dir`; /mcp says "No MCP servers configured"; probe.log not created) [U]. Bundle code (`VGe`, `b4o`) reads `<plugin root>/.mcp.json` of enabled plugins and names servers `<pluginId>/<server>`; why it did not start without a model/session is unknown (maybe started only once a model session runs).

## 4. MCP probe: PASS via `--mcp-config` (not via the plugin)
Headless drive without login: `auggie --mode rpc --mcp-config '{"mcpServers":{"subharness":{"command":"node","args":["/tmp/hx/augment/plugin/probe/shim.mjs"],"env":{"SUBHARNESS_STATE_DIR":"..."}}}}'` and send `{"type":"get_commands"}` on stdin. (`-p` print mode stops at "No API key found for unknown"; the only supported model provider is "augment" so no mock LLM possible; rpc mode needs no login.)
probe.log:
```
START 2026-12-04T07:27:34Z argv=[]
ENVNAMES CI,HOME,NO_UPDATE_NOTIFIER,PATH,PWD,SUBHARNESS_STATE_DIR,TERM,npm_config_audit,npm_config_fund,npm_config_loglevel,npm_config_update_notifier,npm_config_yes
IN {"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"hermes-mcp-client","version":"0.1.0"}},"jsonrpc":"2.0","id":0}
OUT {"result":{"protocolVersion":"2025-11-25","capabilities":{"tools":{"listChanged":true}},"serverInfo":{"name":"subharness","version":"0.1.0"}},...}
IN notifications/initialized ; IN tools/list ; OUT {"result":{"tools":[{"name":"agent",... (log truncated at 400 chars) ; IN ping
```
- **clientInfo: `{"name":"hermes-mcp-client","version":"0.1.0"}`, protocolVersion `2025-11-25`, capabilities `{}`** (no roots, no sampling, no elicitation). Name is generic ("hermes" is Augment's internal package scope `@hermes/*`), identical in all Augment modes presumably.
- Harness-specific env names added: none (CI=1-style, NO_UPDATE_NOTIFIER, npm_config_* come from the `npx`-style shell wrapper). So env markers cannot identify Augment; use clientInfo.name.
- Command is run through a shell: `useShellInterpolation` defaults true, `command` becomes `"node arg1 arg2"` joined by spaces with args=[] (source: extensions/mcp/index.js, `r4o`). Paths with spaces would break unless quoted; set `useShellInterpolation:false` is allowed in config.
- Variable expansion (auggie-v2.mjs `t4o`/`YK`): in plugin `.mcp.json` only `${CLAUDE_PLUGIN_ROOT}`, `${AUGMENT_PLUGIN_ROOT}`, `${AUGGIE_PLUGIN_ROOT}` are replaced (command, args, env values, cwd, url, headers). No `PLUGIN_DATA` of any name. `${PLUGIN_ROOT}` is only expanded in hooks. Other `${VAR}` are left literal.
- MCP tool names to the model: `<tool>_<server>` after replacing `[^a-zA-Z0-9_-]` with `_`, truncated to 64 chars (`IM(server,tool)`; extension mcp/index.js) -> e.g. `agent_subharness`, `send_message_subharness`. NOTE the tool comes first. Collisions get a suffix. Optional tool-search mode (`--enable-tool-search`, `AUGGIE_ENABLE_TOOL_SEARCH`) hides MCP tools behind `find-tool` / `execute-tool` gateway tools.
- Tool-call timeout: default 600000 ms (`WH=6e5`), per-server `timeoutMs` overrides (max 2147483647); `resetTimeoutOnProgress: true` so progress notifications extend it; `maxTotalTimeout` = `timeoutMs` or 1800000 ms (`VH=18e5`). Source: extensions/mcp/index.js `callTool`.

## 5. Native subagent schema (source: auggie-v2.mjs `registerTool` blocks, name "agent")
Tool `agent` (label "agent"). Description (trimmed): "Launch a new agent to handle complex, multi-step tasks autonomously. ... Guidelines: For parallel work, use run_in_background: true on each agent. Foreground calls run sequentially - only one executes at a time. Use run_in_background for work you don't need immediately. You will be notified when it completes. Use steer-subagent to send mid-run messages ... Use explore for codebase searches; plan for architecture/implementation planning; general-purpose for complex tasks that need file editing. ... Agent results are returned as text. Use resume with an agent ID to continue. Use model ... Use thinking ... Use inherit_context ... Use isolation: "worktree"..." Agent types default: `explore`, `plan`, `general-purpose` plus custom `.md` agents in `.augment/agents` (project overrides global; same name overrides default).
```json
{"name":"agent","parameters":{"type":"object","required":["prompt","description","subagent_type"],"properties":{
 "prompt":{"type":"string","description":"The task for the agent to perform."},
 "description":{"type":"string","description":"A short (3-5 word) description of the task (shown in UI)."},
 "subagent_type":{"type":"string","description":"The type of specialized agent to use. Available types: <list>"},
 "model":{"type":"string","description":"Optional model override. Accepts \"provider/modelId\" or fuzzy name (e.g. \"haiku\", \"sonnet\"). Omit to use the agent type's default."},
 "thinking":{"type":"string","description":"Thinking level: off, minimal, low, medium, high, xhigh. Overrides agent default."},
 "max_turns":{"type":"number","minimum":1,"description":"Maximum number of agentic turns before stopping. Omit for unlimited (default)."},
 "run_in_background":{"type":"boolean","description":"Set to true to run in background. Returns agent ID immediately. You will be notified on completion. (only present when background enabled)"},
 "resume":{"type":"string","description":"Optional agent ID to resume from. Continues from previous context."},
 "isolated":{"type":"boolean","description":"If true, agent gets no extension/MCP tools - only built-in tools."},
 "inherit_context":{"type":"boolean","description":"If true, fork parent conversation into the agent. Default: false (fresh context)."},
 "isolation":{"const":"worktree","description":"Set to \"worktree\" to run the agent in a temporary git worktree. Changes are saved to a branch on completion."},
 "schedule":{"type":"string","description":"Opt-in only; cron (6-field) / interval (5m, 1h) / one-shot (+10m or ISO). Forces run_in_background; incompatible with inherit_context and resume. Returns job ID. (only when scheduling enabled)"}}}}
```
Companion tools:
- `get-subagent-result` {agent_id:string (req), wait?:boolean (default false), timeout?:number 0-300 s (needs wait:true, default 30), verbose?:boolean}: "Check a background subagent ... A bounded wait includes time queued and running; unfinished agents continue and send a completion notification. Prefer that notification over repeated checks."
- `steer-subagent` {agent_id:string, message:string}: "Send a steering message to a running subagent ... will interrupt the agent after its current tool execution".
- No list or stop tool seen (stop is UI-only [U]).
Result shape: foreground = text of the agent's final answer (details: modelName, turnCount, toolUses, tokens). Background = text `Agent started in background.\nAgent ID: <id>\nType: <t>\nDescription: <d>\n[Output file: <path>]\n[Position: queued (max N concurrent)]\n\nYou will be notified when this agent completes.\nUse get-subagent-result to retrieve full results, or steer-subagent to send it messages.\nDo not duplicate this agent's work.`
Custom agent frontmatter keys parsed (`.augment/agents/*.md`): model, thinking, max_turns, inherit_context, run_in_background, isolated, isolation, memory, enabled, hidden, finish_tool, color, tool_description, ... (see bundle). MCP tools are available to subagents unless `isolated: true`.
Schema features: typebox (JSON Schema); rejects/strips: [U].

## Blocked hosts / maintainer actions
None blocked. To test plugin-delivered MCP end to end: an Augment login (`auggie auth login`) or a way to run a session; and to find why `.mcp.json` of an enabled plugin did not start headless.
