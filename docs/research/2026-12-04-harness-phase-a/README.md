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
| Copilot CLI 1.0.120 | [copilot.md](copilot.md) | PASS; MCP runs in own-provider mode without a GitHub login (Phase B) | `copilot-cli` (Phase B); env `COPILOT_PLUGIN_ROOT` | `task{mode: sync/background}`, `read_agent`, `write_agent`, `list_agents`, `stop_agent` |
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

## Phase B live check (2026-12-04)

After the native shapes were built and `agentPlugins`, `gemini`, `antigravity` and `cursor` were
switched on, Gemini CLI and Codex were installed again into a throwaway npm prefix and run on a
`git clone` of the repo in `<tmp>`, with a minimal environment (`env -i` with a throwaway `HOME`,
`PATH`, `TERM=dumb`, `LANG=C.UTF-8` and the proxy and CA variables only; no accounts, no real
keys). Result: both list subharness's tools under their own shape's names.

**Gemini CLI 0.72.0: PASS.** `npm install --prefix <tmp>/npm @google/gemini-cli`. In the clone,
`gemini-extension.json`'s `args` pointed at a logging shim (logs the MCP traffic and the
environment's variable names, then runs `mcp/dist/server.js`); the generated `env`
(`SUBHARNESS_CLIENT_TYPE: "gemini"`) and `timeout: 600000` were kept.

```
GEMINI_CLI_TRUST_WORKSPACE=true gemini extensions install <tmp>/repo --consent
  -> Extension "subharness-plugin" installed successfully and enabled.
GEMINI_API_KEY=<dummy> gemini -p hi
  -> exits 1 with HTTP 400 "API key not valid" after MCP discovery (expected)
```

Probe log (trimmed):

```
START envnames=GEMINI_CLI,GEMINI_CLI_NO_RELAUNCH,GEMINI_CLI_TRUST_WORKSPACE,HOME,HTTPS_PROXY,LANG,NO_PROXY,PATH,REQUESTS_CA_BUNDLE,SUBHARNESS_CLIENT_TYPE,TERM,https_proxy,no_proxy SUBHARNESS_CLIENT_TYPE=gemini
IN  initialize  clientInfo {"name":"gemini-cli-mcp-client","version":"0.72.0"}, protocolVersion 2025-11-25
ERR subharness: tool shape gemini (environment)
IN  notifications/initialized, tools/list
OUT tools: invoke_agent, wait, stop, list, models   (schema sizes 1214, 607, 361, 302, 387 bytes)
```

No `SUBHARNESS_STATE_DIR` reaches the server (Gemini has no data variable), so it uses its own
state folder. The shape came from the generated `SUBHARNESS_CLIENT_TYPE` (logged as
"environment"), not from `clientInfo`.

**Codex 0.174.0: PASS.** `npm install --prefix <tmp>/npm @openai/codex`; the clone unchanged.

```
codex plugin marketplace add <tmp>/repo     -> Added marketplace `subharness`
codex plugin add subharness@subharness      -> Added plugin `subharness` from marketplace `subharness`
codex mcp list                              -> subharness  node  <codex home>/plugins/cache/subharness/subharness/0.1.0/mcp/dist/server.js
                                               Env PLUGIN_DATA, PLUGIN_ROOT, SUBHARNESS_STATE_DIR  enabled
codex app-server  (initialize, initialized, mcpServerStatus/list)
  -> subharness tools: spawn_agent, send_input, wait_agent, close_agent, list_agents, models
```

Codex reads `mcp.json`, which carries no client type (it is shared with Copilot, VS Code and
Kiro), so the `codex` shape came from `clientInfo` (`codex-mcp-client` in Phase A; Codex didn't
show the server's stderr line naming the source). Parameters as
listed: `spawn_agent{message, agent_type, model, isolation}`, `send_input{target, message}`,
`wait_agent{targets, timeout_ms}`, `close_agent{target}`, `list_agents{}`, `models{filter}`.
Codex printed its usual warning that it won't create PATH helper binaries under a temporary
folder; nothing was blocked by the network.

**Copilot CLI 1.0.120: PASS (bring-your-own-provider mode, no GitHub login).** With
`COPILOT_PROVIDER_TYPE=openai`, `COPILOT_PROVIDER_BASE_URL`, `COPILOT_PROVIDER_API_KEY` and
`COPILOT_MODEL` set, Copilot loaded the plugin and started its MCP server without a login.

```
IN  initialize  clientInfo {"name":"copilot-cli","version":"1.0.120"}
ERR subharness: tool shape copilot (environment)
OUT tools: task, read_agent, write_agent, list_agents, stop_agent, models
```

The shape came from `COPILOT_PLUGIN_ROOT`. The model sees the tools as `subharness-<tool>` (a
hyphen, e.g. `subharness-task`). Server environment variable names from Copilot:
`CLAUDE_PLUGIN_DATA`, `CLAUDE_PLUGIN_ROOT`, `COPILOT_AGENT_SESSION_ID`,
`COPILOT_CLI_BINARY_VERSION`, `COPILOT_CLI_PATH`, `COPILOT_CLI_RESOLVED_DIST_DIR`, `COPILOT_MODEL`,
`COPILOT_PLUGIN_DATA`, `COPILOT_PLUGIN_ROOT`, `COPILOT_SESSION_CWD`, `PLUGIN_DATA`, `PLUGIN_ROOT`,
`SUBHARNESS_STATE_DIR`. `copilot-cli` was added to the exact client names (-> copilot).

Not re-run in Phase B: Antigravity and Kiro (their MCP servers need a login), and
Cursor, Augment, Devin and VS Code (no CLI install path or an account needed).
