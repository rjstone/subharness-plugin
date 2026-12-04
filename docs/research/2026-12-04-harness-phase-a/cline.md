# Cline CLI report (2026-12-04)

## Versions / install
- `npm install --prefix /tmp/hx/cline/npm cline` -> cline 3.0.76 (bin in `node_modules/cline/bin/cline`; real binary is a bun-compiled
  `@cline/cli-linux-x64`, SDK `@cline/*` 0.2.2). No blocked hosts. `--version` -> `3.0.76`.
- Commands: `cline plugin install|uninstall`, `cline mcp add|remove` (`--yes --json`, stdio after `--`).

## Generator
- Cline has no generated output. `node scripts/build.ts` / `--check`: OK (9 files with only `claude` on). With `agentPlugins: true`: 11 files (`plugin.json`, `mcp.json`), check OK.
- Needed for Cline: a root `package.json` (the repo has none at root besides mcp/) with `"cline": {"plugins":[{"paths":["./cline/index.js"],"capabilities":[...]}]}` pointing at ONE small
  entry file exporting an `AgentPlugin` with `setup(api, ctx)` that registers the MCP server (the plugin installer reads docs: capabilities tools|commands|rules|messageBuilders|providers|automationEvents|hooks). Without a `cline` key, the installer
  auto-creates one listing EVERY .ts/.js in the repo (see below), which is wrong. Alternative: ship docs telling users to run
  `cline mcp add subharness --yes -- node <path>/mcp/dist/server.js` and add `env` + `timeout` by hand in `~/.cline/data/settings/cline_mcp_settings.json`.
  Also needs `.claude/skills` or `.cline/skills` for skills (plugins carry none).

## Plugin install
- `cline plugin install /tmp/hx/cline/plugin` -> exit 0, "Installed plugin from ...", BUT ~45 `Warning: failed to sync plugin MCP servers for <file>` lines:
  with no `package.json`/`cline` key Cline fabricates `package.json` `cline.plugins[0].paths` = every `.ts/.js` file in the repo
  (tests, scripts, mcp/src, mcp/dist/server.js), tries to import each ("Cannot use test outside of the test runner", "Cannot find module 'ajv'", "Invalid plugin module").
  Verdict: technically installs (PASS, noisy), functionally useless. With `agentPlugins` on (root `plugin.json` + `mcp.json`): same result; Cline does NOT load Agent Plugins `mcp.json`
  from `plugin install` nor from a manually placed `~/.cline/plugins/subharness/` (tested; shim never started).
- Install path: `$HOME/.cline/plugins/_installed/local/plugin-<hash>/{package/,package.json}`; uninstall by that name (`plugin uninstall plugin-<hash>`; path form fails).

## MCP config route (works)
- `cline mcp add subharness --yes --json -- node /tmp/hx/cline/plugin/probe/shim.mjs` writes `~/.cline/data/settings/cline_mcp_settings.json`:
  `{"mcpServers":{"subharness":{"transport":{"type":"stdio","command":"node","args":[...],"env":{...}},"timeout":N,"disabled":bool}}}` (env hand-added; `cline mcp add` has no env flag; field is `timeoutSeconds` in the schema, `timeout` seen in settings input [U]).
- Anonymous run worked: `env -i ... cline -P cline "prompt" --json` (default provider `cline`, free model, no key, totalCost 0). `--json` prints JSON lines (`agent_event`, `warning`, `run_result`).
## Probe
```
START ... argv=[]
ENVNAMES CLINE_CONNECTOR_CLI_LAUNCH,CLINE_WRAPPER_PATH,HOME,HTTPS_PROXY,LANG,NODE_EXTRA_CA_CERTS,NO_PROXY,PATH,REQUESTS_CA_BUNDLE,SSL_CERT_FILE,SUBHARNESS_STATE_DIR,TERM,https_proxy,no_proxy
IN  {"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"@cline/core","version":"0.0.0"}}}
OUT {"result":{"protocolVersion":"2024-11-05","capabilities":{"tools":{"listChanged":true}},"serverInfo":{"name":"subharness","version":"0.1.0"}},...}
IN  notifications/initialized ; tools/list ; tools/call models {} -> text list of opencode models
```
- clientInfo.name = `@cline/core`, version `0.0.0`, protocolVersion `2024-11-05`, capabilities `{}` (no roots/sampling). Harness env names added: `CLINE_CONNECTOR_CLI_LAUNCH`, `CLINE_WRAPPER_PATH`. Only listed env + explicit `env` are passed.
- Model saw our tools as `subharness__agent, subharness__send_message, subharness__wait, subharness__stop, subharness__list, subharness__models`; calling `subharness__models` returned the real result. Full six tools listed. PASS.

## Native subagent schema (source: bundled JS of `/tmp/hx/cline/npm/node_modules/@cline/cli-linux-x64/bin/cline`, `strings`)
`spawn_agent` (name, `executionMode:"parallel"`, `timeoutMs:300000`, `retryable:false`):
```json
{"name":"spawn_agent","description":"Spawn a sub-agent with custom instructions for a specialized task. Waits for the sub-agent to finish and returns its result before your next step.",
 "inputSchema":{"type":"object","properties":{"systemPrompt":{"type":"string","description":"System prompt defining the sub-agent's behavior"},"task":{"type":"string","description":"Task for the sub-agent to complete"}},"required":["systemPrompt","task"]}}
```
- Result: `{text, iterations, finishReason, usage:{inputTokens,outputTokens}}`. No model param (uses parent config). Sub-agent tools = builtin set (read_files, search, run_commands, editor...) plus nested spawn_agent; **no MCP tools** (`createSubAgentTools` builds only builtin tools).
- Availability: tool preset flag `enableSpawnAgent`: true in act/plan/search/minimal presets, FALSE in `yolo` (the default for `cline "<prompt>"`: observed tool list `read_files, run_commands, editor, submit_and_exit` + MCP). Headless run adds `submit_and_exit`.
- Teams (`enableAgentTeams`, async): `team_spawn_teammate{agentId,rolePrompt}`, `team_shutdown_teammate{agentId,reason?}`, `team_status{}`, `team_task{action:create|list|claim|complete|block,title,description,dependsOn,assignee,status,taskId,summary,reason}`,
  `team_run_task{agentId,task,taskId?,runMode?:"sync"|"async",continueConversation?}` (async returns `{agentId,mode:"async",status:"queued",runId}`), `team_await_runs{runId?}` (long timeout), `team_cancel_run{runId,reason?}`, `team_list_runs{status?:queued|running|completed|failed|cancelled|interrupted,agentId?,includeCompleted?}`,
  `team_send_message{toAgentId,subject,body,taskId?}`, `team_broadcast{subject,body,taskId?}`, `team_read_mailbox{unreadOnly?}`, `team_mission_log`, `team_cleanup`, `team_create_outcome`, `team_attach_outcome_fragment`, `team_review_outcome_fragment`, `team_finalize_outcome`, `team_list_outcomes`.
## MCP specifics
- Tool names: `${server}__${tool}` sanitized with `[^a-zA-Z0-9_-]+ -> _`; if changed or >64 chars: first 55 chars + `_` + 8-hex sha1 (total 64). (also `mcp__<server>__<tool>` display form for codex-style events.)
- Timeout: default 60 s per request, field `timeout` (seconds) per server, clamped 1..3600; error text "MCP request to "<srv>" timed out after Ns. Increase the "timeout" field ... in cline_mcp_settings.json".
  `callTool({name,arguments},undefined,{timeout,signal})`: no `onprogress`/`resetTimeoutOnProgress`, so progress notifications do NOT extend it. Calls to one server go through `runExclusive(serverName)` (possible serialization per server [U]).
- inputSchema passed through as-is; no stripping found [U: not exercised with exotic keywords].
- Probe tool call result shape to model: raw MCP `{content:[{type:text,text}]}`.
## Needs from maintainer
Nothing for the probe (anonymous provider worked, no blocked hosts). Decide Cline packaging (see Generator).
