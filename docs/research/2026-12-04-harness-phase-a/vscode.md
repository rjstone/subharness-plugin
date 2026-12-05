# VS Code agent plugins (research only)

Work dir /tmp/hx/vscode (docs saved as *.md, source files: runSubagentTool.ts, handler.ts, mcpTypes.ts, mcpServer.ts).

## 1. Generator
Same as Copilot: `agentPlugins=true` + `copilotExtras=true`; `node scripts/build.ts` wrote plugin.json + mcp.json, `--check` ok.
(VS Code reads Agent Plugins root `plugin.json` + `mcp.json`; `com.github.copilot/` for Copilot-only extras; also reads Claude (`.claude-plugin/`, `.mcp.json`) and Copilot formats.)

## 2-4. Install / probe: NOT FEASIBLE headless here
VS Code binary download host `update.code.visualstudio.com` is blocked by the agent proxy
(`CONNECT tunnel failed, response 403 ... no rule or network setting allows this host`). Even with a binary, plugin MCP servers start only inside an
authenticated Copilot chat session (GitHub login), so a probe would need a real account. Docs hosts (code.visualstudio.com, raw.githubusercontent.com) are reachable.
Install paths (docs: agent-plugins.md, agent-plugin-reference.md):
- Marketplace: setting `chat.plugins.marketplaces` (Experimental) = `["owner/repo", "owner/repo#<ref|40-char sha>", "https://host/x.git", "git@host:x.git", "file:///path/to/clone"]`; then install from the Extensions/Agent Customizations UI. The repo's `.claude-plugin/marketplace.json` serves as the catalog.
- Dev copy without installing: setting `chat.pluginLocations` (Experimental) = `{"/path/to/plugin": true}`.
- Enable switch: `chat.plugins.enabled`. Workspace defaults: `.github/copilot/settings.json` / `.claude/settings.json` with `extraKnownMarketplaces`, `enabledPlugins`.
- Plugin MCP servers: root `mcp.json` (Agent Plugins; `${PLUGIN_ROOT}` / `${PLUGIN_DATA}`), or `.mcp.json` for Claude format (`${CLAUDE_PLUGIN_ROOT}`). VS Code expands the token at runtime and also exports it as an env var.
Maintainer test: add `"chat.pluginLocations": {"<clone>": true}` in a VS Code with Copilot signed in, open Chat (Copilot harness), check Customizations > MCP Servers, run any prompt and read probe.log.

## 5. Native subagent schema
VS Code now has several chat "harnesses" (docs: agents/run/subagents.md "Subagents by harness"):
1. **Copilot harness** (default for new work): uses the Copilot CLI agent runtime, so delegation is the native `task` tool (+ `read_agent`, `write_agent`, `list_agents`, `stop_agent`), identical to Copilot CLI (see /tmp/hx/copilot/REPORT.md). Docs: "Copilot uses its native `task` tool rather than Local's `runSubagent`". Plugin MCP servers are launched by that runtime ("delivered with the plugin rather than forwarded as separate editor-managed definitions"), so MCP clientInfo/naming/timeouts match the Copilot CLI row, not the editor's.
2. **Local harness** (deprecated): editor tool `runSubagent` (tool set reference `agent`, enable via Configure Tools > "Run Subagent" (`agent/runSubagent`)). Source: microsoft/vscode `src/vs/workbench/contrib/chat/common/tools/builtinTools/runSubagentTool.ts` (main):
```json
{"name":"runSubagent","inputSchema":{"type":"object","required":["prompt","description"],"properties":{
 "prompt":{"type":"string","description":"A detailed description of the task for the agent to perform"},
 "description":{"type":"string","description":"A short (3-5 word) description of the task"},
 "agentName":{"type":"string","description":"Optional name of a specific agent to invoke. If not provided, uses the current agent."},
 "model":{"type":"string","description":"Optional model for the subagent. Format: \"Model Name (Vendor)\", vendor is usually \"copilot\". Only use to enforce a specific model."}}}}
```
Description: "Launch a new agent to handle complex, multi-step tasks autonomously. This tool is good at researching complex questions, searching for code, and executing multi-step tasks. ... - Agents do not run async or in the background, you will wait for the agent's result. - When the agent is done, it will return a single message back to you. The result ... is not visible to the user ... - Each agent invocation is stateless. You will not be able to send additional messages to the agent ... - If the user asks for a certain agent, you MUST provide that EXACT agent name (case-sensitive)". No companion tools (no wait/send/stop/list). Result = the subagent's single final message. Model must not exceed the main model's cost multiplier. Nested subagents off by default (`chat.subagents.allowInvocationsFromSubagents`, max depth 5).
3. Claude and Codex harnesses (use their own native tools).

### MCP in the editor (Local harness / non-plugin servers) (source: mcp/common/mcpServerRequestHandler.ts, mcpTypes.ts, mcpServer.ts)
- `initialize`: `protocolVersion: MCP.LATEST_PROTOCOL_VERSION` (current spec), capabilities `roots{listChanged}`, `sampling`, `elicitation{form,url}`, `tasks`, `extensions["io.modelcontextprotocol/ui"]`; **`clientInfo = {name: productService.nameLong, version: productService.version}`** i.e. "Visual Studio Code" (stable), "Visual Studio Code - Insiders", "Code - OSS" for builds.
- Tool names for the model: `mcp_<server-prefix>_<tool>`, prefix = `mcp_` + lowercased server name `[^a-z0-9_.-]`->`_` limited to 18 chars total with a hash/counter suffix on collision, whole id: `.`->`_`, **max 64 chars** (`McpToolName.MaxLength=64`, `MaxPrefixLen=18`). Tool reference in the UI: `<server>/<tool>`.
- Tool-call timeout and progress behaviour: not found [U].
- Our schemas: JSON Schema subset handling not checked [U].

## Maintainer actions
VS Code live check needs a desktop/VS Code CLI install (blocked host: update.code.visualstudio.com, also vscode.download.prss.microsoft.com / marketplace hosts) and a signed-in Copilot account.
