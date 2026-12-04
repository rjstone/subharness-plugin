# Harness install tests and native subagent schemas (Phase A, 2026-12-04)

One report per harness, written by research agents that ran each harness in a throwaway copy of
this repo (`/tmp/hx/<harness>/` in a cloud sandbox, with a minimal environment and no accounts).
Each report covers: turning the harness on in the generator, installing the harness and the
plugin, an MCP probe (a logging shim around `mcp/dist/server.js` recording `initialize`,
`clientInfo`, environment variable names and `tools/list`), and the harness's own subagent tool
schema, with sources. Facts marked [U] are unverified. Paths under `/tmp/hx` no longer exist.

| Harness | Report | Plugin install | `clientInfo.name` | Native subagent tools |
|---|---|---|---|---|
| Gemini CLI 0.72.0 | [gemini.md](gemini.md) | PASS (needs `GEMINI_CLI_TRUST_WORKSPACE=true`); generator blocked by `{data}` until the template fix | `gemini-cli-mcp-client` (`gemini mcp list`: `mcp-test-client`); env `GEMINI_CLI=1` | `invoke_agent{agent_name, prompt}`, blocking |
| Cursor 2026.12.02 | [cursor.md](cursor.md) | copied to `~/.cursor/plugins/local/`; no install command; MCP needs login | unverified (SDK default `cursor`) | `Task{description, prompt, subagent_type, model, resume, ...}` |
| Antigravity 1.5.24 | [antigravity.md](antigravity.md) | PASS (`agy plugin install`); `--strict` validate fails on the full repo | needs Google login | `invoke_subagent`, `send_message`, `manage_subagents`, `define_subagent`; async |
| Codex 0.174.0 | [codex.md](codex.md) | PASS (local marketplace) | `codex-mcp-client` | v1 `spawn_agent`, `send_input`, `resume_agent`, `wait_agent`, `close_agent`; v2 adds `followup_task`, `list_agents`, `stop_agent`, `interrupt_agent` |
| Copilot CLI 1.0.120 | [copilot.md](copilot.md) | PASS; MCP needs GitHub login | unverified; env `COPILOT_PLUGIN_ROOT` | `task{mode: sync/background}`, `read_agent`, `write_agent`, `list_agents`, `stop_agent` |
| VS Code | [vscode.md](vscode.md) | research only | product name (`Visual Studio Code`) | Copilot's `task` family; older `runSubagent` |
| Kiro 3.8.2 | [kiro.md](kiro.md) | PASS (`kiro-cli powers install`); MCP needs login | unverified | `invoke_sub_agent` (schema not published); ACP `agentCrew`, `sessionManagement` |
| Augment Auggie 1.2.3 | [augment.md](augment.md) | PASS with caveats (enable by hand; plugin MCP didn't start headless) | `hermes-mcp-client` | `agent{prompt, description, subagent_type, run_in_background, resume, isolation, ...}`, `get-subagent-result`, `steer-subagent` |
| Devin 3000.16.16 | [devin.md](devin.md) | harness installs; plugin install needs login | unverified (binary has `devin-cli`) | `run_subagent{title, prompt, profile, is_background, resume}`, `read_subagent{agent_id, block, timeout}` |
| Cline CLI 3.0.76 | [cline.md](cline.md) | `cline plugin install` exits 0 but is unusable; manual `cline mcp add` works | `@cline/core`; env `CLINE_CONNECTOR_CLI_LAUNCH` | `spawn_agent{systemPrompt, task}`, blocking; teams tools |
| Amp | [amp.md](amp.md) | needs login (plugins are notarized) | unverified | Task (server-side); thread tools |

How each harness names MCP tools to the model: `mcp__<server>__<tool>` (Codex, Devin, Amp
local), `mcp_<server>_<tool>` (Gemini, VS Code, Antigravity eager tools), `<tool>_<server>`
(Augment), `<server>__<tool>` (Cline). Shortest MCP call timeouts: Cline 60 s, Antigravity
180 s, Copilot 180 s [U], Codex 300 s, Gemini 600 s (none of these extend on progress, except
Augment's 10 min).
