# Gemini CLI report (gemini-cli 0.72.0, 2026-12-04)

## Generator
- `harnesses.gemini=true`: `node scripts/build.ts` fails: `mcp server subharness (gemini): {data} has no equivalent there`.
- `mcp/src/config.ts` stateDir(): when `SUBHARNESS_STATE_DIR` is unset (or contains "${") it falls back to
  `$XDG_STATE_HOME/subharness` or `~/.local/state/subharness` (Windows: `%LOCALAPPDATA%\subharness`).
  Smallest fix: drop the `env` block from mcp/servers.json (or make the generator omit env entries containing `{data}`
  for harnesses without a data variable, keeping them for the rest). Applied in my copy by removing env: build OK, `--check` OK,
  wrote `gemini-extension.json` (+ .mcp.json update). Manifest name is `subharness-plugin` (repo name), args use `${extensionPath}`.
- Gemini does not provide a data dir variable; Gemini extension variables: `${extensionPath}`, `${workspacePath}`, `${/}` (docs).

## Install
- npm install --prefix /tmp/hx/gemini/npm @google/gemini-cli -> 0.72.0, no blocked host.
- `gemini extensions install <path>` asks "Do you trust the files in this folder?" and aborts non-interactively. `--consent` does NOT
  skip that. Env `GEMINI_CLI_TRUST_WORKSPACE=true` does (also `GEMINI_CLI_TRUSTED_FOLDERS_PATH` file). Then:
  `gemini extensions install /tmp/hx/gemini/plugin --consent` -> "Extension "subharness-plugin" installed successfully and enabled.
  MCP servers: subharness. Agent skills: subharness: ..." PASS. Install COPIES the plugin to `~/.gemini/extensions/subharness-plugin`
  (so probe.log is written there, not in the source copy). Use `extensions link <path>` to avoid the copy.
- `gemini mcp list` -> `subharness (from subharness-plugin): node .../probe/shim.mjs (stdio) - Connected`.

## Probe
- `gemini mcp list` (no model): initialize clientInfo `{"name":"mcp-test-client","version":"0.0.1"}`, caps `{}`, then only `ping`, no tools/list.
- Real session start (`gemini -p hi` with a dummy `GEMINI_API_KEY`, fails with HTTP 400 from the API AFTER MCP discovery, so no model/account needed):
  `initialize` params: protocolVersion "2025-11-25", capabilities `{"roots":{"listChanged":true}}`,
  clientInfo `{"name":"gemini-cli-mcp-client","version":"0.72.0"}`; then notifications/initialized, `tools/list` (six tools returned).
- Env names the server sees: GEMINI_CLI (=1 identification marker), GEMINI_CLI_NO_RELAUNCH, GEMINI_CLI_TRUST_WORKSPACE (mine), plus those I passed.
  Gemini does not add any other GEMINI_* to the MCP child. Marker: `GEMINI_CLI` (bundle chunk-CP2ZRJOD.js: GEMINI_CLI_IDENTIFICATION_ENV_VAR).
  NODE_EXTRA_CA_CERTS/SSL_CERT_FILE were not passed through (gemini filters env for stdio MCP; not investigated further).

## Native subagent tool (CORRECTS prior research: not one tool per agent)
In 0.72.0 there is ONE tool `invoke_agent` (class AgentTool, `packages/core/dist/src/agents/agent-tool.js`, bundle/chunk-CP2ZRJOD.js ~line 375670;
AGENT_TOOL_NAME = "invoke_agent", line 296737). Display name "Invoke Subagent", description
"Invoke a subagent to perform a specific task or investigation." Kind.Agent.
```json
{"name":"invoke_agent","description":"Invoke a subagent to perform a specific task or investigation.",
 "parameters":{"type":"object","properties":{
  "agent_name":{"type":"string","description":"Name of the subagent to invoke"},
  "prompt":{"type":"string","description":"The COMPLETE query to send the subagent. MUST be comprehensive and detailed. Include all context, background, questions, and expected output format. Do NOT send brief or incomplete instructions."}},
  "required":["agent_name","prompt"]}}
```
- No model/background/resume/isolation params. No wait/stop/list/send companion tools. Blocking call.
- Agent list is injected into the system prompt, not the schema: `# Available Sub-Agents` with `<subagent><name>..</name><description>..</description></subagent>`
  (renderSubAgents, line ~354447; variant `- name -> description` at ~355140): "You can invoke them using the invoke_agent tool by passing their name to the `agent_name` parameter."
- Users address them as `@name` in the prompt (docs/core/subagents.md); built-ins: codebase_investigator, cli_help, generalist, browser_agent (off by default).
- Result the model sees (LocalSubagentInvocation, line ~372315):
  `Subagent '<name>' finished.\nTermination Reason: <GOAL|MAX_TURNS|TIMEOUT|...>\nResult:\n<text>`; data.agentId in non-model fields.
- Agent definition (`.gemini/agents/*.md` or extension `agents/`; docs/core/subagents.md "Configuration schema"): frontmatter
  name (slug), description, kind local|remote, tools[] (wildcards `*`, `mcp_*`, `mcp_<server>_*`; omitted = inherits all), mcpServers, model (default inherit),
  temperature (default 1), max_turns (default 30), timeout_mins (default 10).
- If the Gemini-shaped facade is wanted: expose `invoke_agent{agent_name,prompt}`, with agent_name = our profile (e.g. subharness-reader/editor) and the model chosen
  elsewhere (e.g. encoded in the agent name or env/config). Prior research row "one tool per agent" is outdated for 0.72.0 (possibly true for older versions; [U]).

## MCP tool naming and limits
- Model sees `mcp_<server>_<tool>` -> `mcp_subharness_agent`, `mcp_subharness_send_message`, ... `generateValidName` (chunk-CP2ZRJOD.js:287904): adds `mcp_` prefix,
  replaces chars outside `[a-zA-Z0-9_\-.:]` with `_`, leading non-letter/underscore gets `_`, max 64 chars; longer names truncated to first 30 + "..." + last 30.
  Wildcards for policy: `mcp_*`, `mcp_<server>_*`, `mcp_*_<tool>`. Extension tools keep server name (not extension name).
- Schema: `inputSchema` passed unchanged as `parametersJsonSchema` (full JSON Schema, no stripping found in the CLI; the Gemini API may reject some features server-side [U]).
- Timeout: per-server `timeout` in settings/extension mcpServers (ms), default MCP_DEFAULT_TIMEOUT_MSEC = 600000 (line 390952); applied to every tools/call
  (McpCallableTool2, line 391699). Passed WITHOUT `resetTimeoutOnProgress`, so progress notifications do NOT extend it (they are only displayed: tool call sends
  `_meta.progressToken`, handler emits `coreEvents.emitMcpProgress` -> UI). Hard wall 10 min unless `timeout` set in the extension's mcpServers.
  Prior-research row ("progress tokens tracked") is true for display only. Roots: client declares `roots.listChanged`.

## Blocked hosts / maintainer actions
- None blocked (registry.npmjs.org OK). No account needed for install, mcp list, or tools/list (dummy key only).
- Maintainer: decide `{data}` handling for Gemini (see above); gemini install in CI/non-interactive needs `GEMINI_CLI_TRUST_WORKSPACE=true`.
- Files: /tmp/hx/gemini/plugin (modified copy), /tmp/hx/gemini/g.sh (minimal-env launcher, contains a dummy key), probe log at
  /tmp/hx/gemini/home/.gemini/extensions/subharness-plugin/probe/probe.log
