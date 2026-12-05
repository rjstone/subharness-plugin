# GitHub Copilot CLI 1.0.120 (npm @github/copilot)

Work dir /tmp/hx/copilot (plugin copy: plugin/, HOME: home/). Runtime unpacked to home/.cache/copilot/pkg/linux-x64/1.0.120/
(app JS `cli-main.js`; the agent runtime is a Rust addon `prebuilds/linux-x64/runtime.node`, 181 MB, where tools live).

## 1. Generator
Switches: `agentPlugins=true` + `copilotExtras=true`. `node scripts/build.ts` -> wrote `plugin.json` and `mcp.json` (2 files, same as Codex);
`--check` ok. copilotExtras writes nothing here because the repo has no `agents/` (it would write `com.github.copilot/agents/<n>.agent.md`).
No errors.

## 2. Install harness
Same npm command as Codex. `copilot --version` -> `GitHub Copilot CLI 1.0.120.` ("Run 'copilot update'" hint).
Blocked: its startup release check calls api.github.com via `gh`; log shows `HTTP 403 response does not appear to originate from GitHub`
(agent proxy). Harmless; update check skipped.

## 3. Install plugin: PASS (two ways)
```
copilot plugin install /tmp/hx/copilot/plugin
  Plugin "subharness" installed successfully. Installed 1 skill.
  Warning: Direct plugin installs (repos, URLs, local paths) are deprecated. Only plugin@marketplace installs will be supported in a future release.
copilot plugin list -> Installed plugins: subharness (v0.1.0)      (copied to ~/.copilot/installed-plugins/_direct/plugin-<hash>/)
```
Marketplace form (the repo works as a marketplace via `.claude-plugin/marketplace.json`):
```
copilot plugin marketplace add /tmp/hx/copilot/plugin    -> Marketplace "subharness" added successfully.
copilot plugin install subharness@subharness            -> installed. Installed 1 skill.
  Enabled "subharness@subharness". It is loaded live from /tmp/hx/copilot/plugin, so edits take effect on the next session - nothing was copied.
copilot plugin list -> Live Plugins (loaded from a local marketplace directory, never copied): subharness@subharness (v0.1.0) (enabled)
copilot mcp list    -> Plugin servers: subharness (local)
copilot mcp get subharness -> Type local, Command `node ${PLUGIN_ROOT}/probe/shim.mjs`, Source Plugin,
   Environment: SUBHARNESS_STATE_DIR, CLAUDE_PLUGIN_ROOT, COPILOT_PLUGIN_ROOT, PLUGIN_ROOT, CLAUDE_PLUGIN_DATA, COPILOT_PLUGIN_DATA, PLUGIN_DATA
```
Copilot picked the Agent Plugins `plugin.json` + `mcp.json` (the root `.mcp.json`/`.claude-plugin` also exist). It sets `PLUGIN_*`, `COPILOT_PLUGIN_*` and `CLAUDE_PLUGIN_*` names for the server.

## 4. Probe: BLOCKED (authentication)
MCP servers are not started until a session is authenticated.
- `copilot -p "say hi"` -> `Error: No authentication information found.`
- with `COPILOT_GITHUB_TOKEN=<dummy fine-grained-looking value>` -> `Authentication token found but could not be validated. Failed to fetch PAT user login (403): ... This GitHub API path is not available: sessions are bound to their configured repositories` (the agent proxy blocks api.github.com `/user`). (The dummy value was not a real token; nothing real was sent.)
- `copilot --acp` (ACP over stdio): `initialize` answers, `session/new` -> `Authentication required (-32000)` (log: `no authentication available for this ACP connection`). No MCP server started, no probe.log.
So clientInfo.name could not be observed here. **Phase B (2026-12-04): `{"name":"copilot-cli","version":"1.0.120"}`**, seen in bring-your-own-provider mode without a GitHub login (README, "Phase B live check"). What is known: the MCP client lives in the Rust runtime; its `clientInfo` name string was not found in
runtime.node strings [U]. Candidate to confirm on a real login: probably a `copilot`-ish name. **Maintainer action**: run once with a real GitHub login
(`copilot` then `/login`, or COPILOT_GITHUB_TOKEN) with the probe shim in place: `copilot -p "list tools" --allow-all-tools`, then read probe/probe.log.
Needs hosts: api.github.com, github.com, api.githubcopilot.com (+ copilot-proxy/telemetry hosts).
Env markers (known, from `mcp get`): `COPILOT_PLUGIN_ROOT`, `COPILOT_PLUGIN_DATA` (unique to Copilot, and set for plugin servers) plus `PLUGIN_ROOT/DATA` and `CLAUDE_PLUGIN_*`. Usable as a Copilot marker: `COPILOT_PLUGIN_ROOT`.

## 5. Native subagent schema (source: strings of runtime.node 1.0.120; names confirmed in cli-main.js constants `task`, `list_agents`, `read_agent`, `write_agent`)
Tools (all flat, no prefix):
### `task` (launch). Params recovered from the descriptor strings; the exact key names `model`, `mode`, `name`, `agent_type`, `description`, `prompt` are also confirmed by built-in prompts ("Use the task tool with agent_type: \"rubber-duck\"", "`mode: \"background\"`, `name: \"rem-consolidate\"`, `description: ...`, `prompt: ...`", "Always use `mode: \"sync\"`", "Omit mode and model unless the user requests them"). Types/required flags for these are [U]:
| param | notes |
|---|---|
| `description` | "3-5 word UI intent." |
| `prompt` | "Task; include complete context." (alt: "Task, essential context, and constraints.") |
| `agent_type` | "Agent type." enum of available agents, built-ins: explore, general-purpose, code-review, rubber-duck, research, security-review, plus user/plugin agents (`<available_agents>` list injected into context) |
| `name` | "Short agent name." (used to address background agents) |
| `model` | optional; "Omit mode and model unless the user requests them" |
| `mode` | enum `"sync"` | `"background"`; "Use \"sync\" by default; \"background\" only with independent work."; sync = "waits"; background = "returns immediately. Await results before use." |
| `context_tier` | string [U] (string present in runtime) |
| a wait/timeout value | "Wait up to this many seconds for the first answer. -1 (default): sync with no caller deadline. 0 starts a background agent and returns immediately ... If the call returns before an answer, the agent keeps running" [U key name]; env `COPILOT_TASK_WAIT_TIMEOUT_SECONDS` exists in cli-main.js |
Result: sync -> the agent's final message; background -> message "use read_agent for its answer / you'll be notified when it finishes; use it only with independent work", plus an agent_id ("Use read_agent with agent_id \"...\"").
Description (excerpt): "Launch specialized agents in separate context windows for specific tasks." ... "Each agent is stateless - provide complete context in your prompt" (for one-shot kinds); "Do not delegate work you can finish in five or fewer direct tool calls ... Use background mode only while doing independent work; do not poll."
### Companion tools (exact JSON schemas from the binary)
- `read_agent`: `{"type":"object","properties":{"agent_id":{"type":"string","description":"Background agent ID from a task result or notification."},"wait":{"type":"boolean","description":"Wait for completion; default false returns current status."},"timeout":{"type":"number","description":"Wait timeout in seconds (default 30, max 180)."},"since_turn":{"type":"integer","minimum":0,"description":"Inclusive 0-based start index. For example, since_turn: 0 returns turns 0, 1, ..."}},"required":["agent_id"]}`. Desc: "Reads a background agent's status and results by agent_id. Statuses: running, idle, completed, failed, cancelled. ... Multi-turn reads return full history; since_turn sets an inclusive 0-based start. wait: true blocks (optional timeout)."
- `write_agent`: `{"properties":{"agent_id":string,"agent_ids":string[] (1-16, unique),"scope":enum["siblings","children"],"message":string},"required":["message"],"oneOf":[exactly one of agent_id | agent_ids | scope]}`. Desc: "Sends a message to one or more running or idle background agents, delivered as a new user turn in each agent's conversation." Steers a running turn or starts an idle agent's next turn.
- `list_agents`: `{"properties":{"include_completed":boolean (default true),"scope":enum["siblings","children","all"]}}` (no required). Desc: "Lists visible background agents by status: running, idle, completed, failed, or cancelled."
- `stop_agent`: `{"properties":{"agent_id":string "ID of the agent to stop."},"required":["agent_id"]}`. "Stops an agent you started and any agents it started. Stopping is final." (Idle agents keep context for follow-ups; stop is not routine cleanup.)
Notes: MCP-backed tasks ("(one-shot) MCP tasks support read_agent only"). Idle agents accept write_agent for same-task follow-ups. Completion notifications arrive as a new turn. Reads only agents owned by the session.

### MCP behaviour (not verified live; blocked by auth)
- Tool naming for plugin MCP servers: not confirmed [U]. GitHub's own MCP tools appear as `github-mcp-server-<tool>` in Copilot docs [U]; the runtime mentions "tool namespace collides with an MCP server namespace; presenting its tools without a namespace". Length limit [U].
- Timeouts: `copilot mcp add --timeout <ms>` (1-4294967295) sets a per-server timeout; default 180 s and "cancelled at 10x with progress" come from the earlier research note [U, not re-verified].
- `copilot mcp add` tool filter `--tools` ("*" or names). Servers' initialization `instructions` are only included for allowlisted servers unless `--allow-all-mcp-server-instructions` (so do NOT rely on server `instructions`).
