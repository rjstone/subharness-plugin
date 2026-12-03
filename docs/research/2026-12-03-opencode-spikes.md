# opencode v2.4.4 spikes for subharness

Date: 2026-12-03. Server: `opencode serve` from opencode v2.4.4 (`@opencode/sdk` 2.4.4 exists; every call
below is plain `fetch`). Scripts and their captured output: `docs/research/spikes/` (`run-all.sh`, `output/*.txt`).

## Read this first

- **No free model could be driven.** All ten `opencode/*-free` models answered `idle.outcome = "failed"`,
  `error.type = "provider.free-limit"` (HTTP 429, `retryAfterMs` about 13 h; `tidepool-alpha-free`:
  `provider.invalid-request`) (`output/q0-real-free-model.txt`). Everything that needs a model that calls tools
  (Q1, Q3, Q4, Q5, Q6) was therefore verified against `spikes/mock-llm.mjs`, a deterministic OpenAI-compatible
  server registered as provider `mock` through `OPENCODE_CONFIG_CONTENT`. The server-side behaviour (permissions,
  events, cwd, agents) is real; model quality is not tested.
- All routes are `/api/...`. Auth is HTTP Basic, user `opencode`, password from the `OPENCODE_PASSWORD` env var
  of the server process (we choose it, so no need to parse the log).
- Start a private server: `opencode serve --hostname 127.0.0.1 --port <n>` (flag `--standalone` is NOT accepted by
  `serve`; it is a global flag of the other commands). `GET /api/info` is the readiness probe.
- **A location loads lazily.** The first request for a directory returns empty `/api/model`, `/api/provider` and
  agent lists with only built-ins; providers, models and config agents appear in 0.3 to 3 s (events
  `provider.updated`, `model.updated`, `agent.updated`). Poll (`/api/model` until non-empty, agent list until the
  injected agent id shows) or wait for those events before creating sessions.
- A turn is: `POST /api/session/{id}/prompt` (returns once queued) then `POST /api/experimental/session/{id}/wait`
  (204 when the turn is over) then `GET /api/session/{id}/message` (newest first).
- The location of a session is `{"location": {"directory": "<abs path>"}}` in the `POST /api/session` body. For
  GET routes the query is `location[directory]=<urlencoded>` (deepObject).

## Q1. Prompt with provider/model, variant and agent: session level, not prompt level (positive)

`POST /api/session/{id}/prompt` body is only `{text, files?, agents?, skills?, metadata?, delivery?: "steer"|"queue",
resume?, id?}`. Extra fields (`model`, `agent`, `variant`) are accepted with 200 and **silently ignored**. Choose
them on the session:

```json
POST /api/session
{ "agent": "<agent id>", "model": {"providerID": "opencode", "id": "deepseek-v4.1-flash-free", "variant": "high"},
  "location": {"directory": "/abs/dir"}, "title": "...", "permissions": [ {action,resource,effect} ], "metadata": {} }
```

- `model.variant` takes the variant `id`s listed by `GET /api/model` (`variants[].id`); omitted gives
  `"variant": "default"`. Verified: variant `deep` sent `reasoning_effort: high` to the model, `fast` sent `low`
  (`output/q1-prompt.txt`).
- Change between prompts with `POST /api/session/{id}/model` `{"model": {providerID,id,variant?}}` (204) and
  `POST /api/session/{id}/agent` `{"agent": "<id>"}` (204). Each assistant message records the `agent` and
  `model{id,providerID,variant}` it ran with.
- **Always send `model` on create.** A session created with an agent but no model did not start a model request
  (the agent's own `model` is not applied; `output/q3-agents.txt`).
- **No validation.** Unknown provider, model, variant or agent ids return 200 on create; the failure comes later
  as a failed turn. Validate against `GET /api/model` and `GET /api/agent` in the backend.
- Fallback named in the brief (session-level model) is the mechanism itself; per-prompt override does not exist.

## Q2. Isolating a private server's state (positive, with a credential caveat)

`opencode debug paths` (`output/q2-isolation.txt`, section 1) shows which variable moves what:

| Variable | Moves |
|---|---|
| `XDG_DATA_HOME` | data dir `<x>/opencode`: `opencode.db` (+`-wal`, `-shm`), `log/`, `repos/` |
| `XDG_STATE_HOME` | state dir `<x>/opencode` |
| `XDG_CACHE_HOME` | cache dir `<x>/opencode` (`bin/`) |
| `OPENCODE_DB=<file>` | only the sqlite file; logs stay in the data dir |
| `XDG_CONFIG_HOME` | config dir (`<x>/opencode/opencode.json[c]`); **leave it unset** to keep reading the user's `~/.config/opencode` |

Recommended private-server env: `XDG_DATA_HOME`, `XDG_STATE_HOME`, `XDG_CACHE_HOME` pointed at a private root
(e.g. `${CLAUDE_PLUGIN_DATA}/opencode/{data,state,cache}`), plus `OPENCODE_PASSWORD`. Verified on a server with
exactly those three: every file it wrote (db, log) lives under the private root; the user's real
`opencode.db` size did not change; sessions created there are only in the private db.

- **Config is still read** with only those three moved: a marker agent from `<XDG_CONFIG_HOME>/opencode/opencode.json`
  appeared in `GET /api/agent`; `opencode --standalone debug config` lists that file as a source.
- **Auth caveat.** Credentials are rows of the `credential` table in `opencode.db` (`GET/POST /api/credential`,
  `POST /api/integration/{id}/connect/key`), i.e. under `XDG_DATA_HOME`. Moving the data dir therefore drops
  saved credentials: a credential persisted across a restart of the same data dir, was absent in a different
  data dir, and was present again after copying `opencode.db`(+`-wal`,`-shm`) into the new data dir. Options for
  v0.1: (a) rely on provider keys in environment variables (the env is inherited; opencode's own free models
  need none), (b) copy the user's `opencode.db` into the private data dir at startup (copies their secrets and
  history: do it only on request), (c) `POST /api/credential` `{integrationID, label, value:{type:"key",key}}`
  after start. The real db was never read or written by these spikes.
- **Do two servers conflict without isolation?** Two servers on one shared data dir both start and both write;
  each sees the other's sessions (shared db), no lock errors. So there is no hard conflict, but the user's
  sessions and ours would mix (and the user's shared background `serve --service` uses the same db), which is why
  we isolate.
- `opencode models`, `opencode service ...` and other CLI commands talk to the shared background service unless
  `--standalone`: they auto-start it (a plain `opencode models` started one during these spikes). The backend must
  only use its own `opencode serve` child.

## Q3. Injecting agents with permissions (positive)

`OPENCODE_CONFIG_CONTENT` is a JSON string with the opencode.json schema (https://opencode.ai/config.json). v2 keys:
`agents` (not v1 `agent`), `permissions`, `providers`, `model`. Agent fields: `description`, `mode`
(`subagent|primary|all`), `system`, `model` (`"provider/model#variant"` or `{providerID,model,variant}`), `steps`
(max model steps), `hidden`, `disabled`, `color`, `request`, `permissions` (array of `{action, resource, effect}`).

```json
{"agents": {"sh-reviewer": {"description": "...", "mode": "subagent", "system": "...", "steps": 20,
  "permissions": [ {"action":"shell","resource":"*","effect":"deny"}, {"action":"shell","resource":"git status","effect":"allow"} ]}}}
```

(`output/q3-agents.txt`)
- Precedence for the same agent id: **injected (`OPENCODE_CONFIG_CONTENT`) > project (`<dir>/opencode.json`) > user
  (`<XDG_CONFIG_HOME>/opencode/opencode.json`)**. Agents that exist in only one layer are all present (merged).
  Confirmed end to end: the model request's system prompt carried the injected `system`, not project or user.
- Effective `permissions` of an agent = built-in defaults, then the user's/project's global `permissions`, then
  the agent's own rules, in that order (see the `same.permissions` line). Later rules win (Q6), so an agent's own
  rules override global ones.
- Session-level `permissions` on `POST /api/session` are "applied on top of the agent's rules" (spec).
- A session picks the agent by id (Q1). `GET /api/agent` lists injected agents once the location has loaded.

## Q4. Two directories concurrently on one server (positive)

`output/q4-concurrency.txt`: three sessions with `location.directory` a, b, c, each turn made of two 2 s model
responses and a `shell pwd` call: one turn 4.3 s, three at once 4.5 s total (serialised would be 13 s). Each
`pwd` printed that session's own directory. One server handles any number of directories; `location` is fixed at
session creation (`POST /api/session/{id}/move` exists to change it).

## Q5. Events (positive)

`GET /api/event` is SSE; each `data:` line is JSON `{id, created, type, location?, data:{...}, durable?}`.
Filter with repeated `types=a&types=b` (a comma list matches nothing). All session events carry `data.sessionID`;
a stream covers every session and location on the server, so filter by `sessionID`. It is volatile (events
during a disconnect are lost): read state with `GET /api/session/{id}/message` after `wait`.

| Need | Event (`type`) and fields |
|---|---|
| step count | `session.step.started` (`data.agent`, `data.model`, `data.assistantMessageID`); count them. `session.step.ended` has `finish` (`tool-calls`, `stop`, ...) and `tokens`. 4 steps for 3 tool calls + final text |
| tool call | `session.tool.input.started` (`data.id` = call id, `data.name`), `session.tool.called` (`data.id`, `data.input`), then `session.tool.success` (`data.id`, `data.content[]`, `data.metadata`) or `session.tool.failed`. The success/called events carry no tool name: map `id` from `input.started` |
| file edits | tool names `edit` (input `path`, `oldString`, `newString`, `replaceAll`) and `write` (input `path`, `content`); the `edit` success carries `data.metadata.files[{file, patch}]` (unified diff). `GET /api/session/{id}/diff` returned `[]` for these runs and `filesystem.changed` did not fire: derive edits from tool events |
| shell | tool name `shell` (not `bash`: a model calling `bash` is auto-repaired to `shell`); input `command`, `workdir`, `timeout`, `background`; success metadata `{exit, status}` |
| text | `session.text.started`, `session.text.delta` (`data.delta`), `session.text.ended` (`data.text`, full text) |
| reasoning | `session.reasoning.started/delta/ended` |
| compaction | `session.compaction.started` (`reason: "manual"\|"auto"`), `session.compaction.delta` (`text`), then `session.compaction.ended` (`text`, `model`, `tokens`) or `session.compaction.failed` (`error`). A `compaction` message with `status` completed/failed and `summary` is stored. Manual trigger: `POST /api/session/{id}/compact` `{}` |
| idle / done | `session.execution.started`, then exactly one of `session.execution.succeeded`, `session.execution.failed` (`data.error`), `session.execution.interrupted`. `POST .../wait` returns 204 at the same time; the newest message is `{type:"idle", outcome:"succeeded"\|"failed", error?}` |
| errors | `session.step.failed` (`data.error`: `type`, `message`, `status`, `response.body`) then `session.execution.failed`; `session.retry.scheduled` (listed in the event enum, not captured here) is the retry notice. 4xx fails at once (`provider.invalid-request`); a 5xx is retried with backoff and kept `wait` open about 88 s (`provider.internal` at the end); quota: `provider.free-limit` |
| usage | `session.usage.updated` (`data.cost`, `data.tokens`) after every step |
| permission | `permission.asked` (`data.id`, `action`, `resources[]`, `save[]`, `source`) and `permission.replied` |

- **`steps` is a native max-turns limit.** Agent `steps: 2` and a model that wanted 6 tool calls ran 2 steps, then
  `execution.succeeded` with idle outcome `succeeded` (the limit is not reported as an error: detect it by
  counting `step.started` against `steps`). So the design's server-side `max_turns` fallback is not needed.
- **`ask` blocks forever headless.** A rule with `effect: "ask"` emitted `permission.asked` and the turn stayed
  open (`GET /api/session/{id}/permission` lists it; `POST .../permission/{requestID}/reply` answers). Use only
  `allow` and `deny` in subagent agents, and keep a timeout on `wait` plus `POST /api/session/{id}/interrupt`.

## Q6. Permission syntax: allow listed shell commands, deny the rest, deny edit and write (positive, with traps)

Rule: `{"action": "<tool>", "resource": "<glob>", "effect": "allow|deny|ask"}`. Action names equal tool names:
`shell`, `edit`, `write`, `read`, `glob`, `grep`, `webfetch`, `websearch`, `subagent`, `execute`, `skill`,
`question`. **The last matching rule wins** (`output/q6-permissions.txt`):

```json
[ {"action":"shell","resource":"*","effect":"deny"},
  {"action":"shell","resource":"git status","effect":"allow"}, {"action":"shell","resource":"ls","effect":"allow"},
  {"action":"edit","resource":"*","effect":"deny"}, {"action":"write","resource":"*","effect":"deny"} ]
```

- Same rules with the `shell *` deny **last** disabled the shell tool completely ("No tool named shell is currently
  available"): put the catch-all deny first, specific allows after.
- `edit`/`write` with `*` deny: the tools are removed from the agent (a call returns `No tool named "write" is
  currently available`); the files were not created or changed. A denied shell command returns tool state
  `error` with `{"type":"permission.rejected","message":"Permission denied: shell"}` and had no side effect.
- Compound commands are split and checked per part: `ls; touch f`, `ls && touch f`, `ls $(touch f)` and
  `git status | tee f` were all denied; `touch f` alone denied; nothing created.
- **Trap: a trailing `*` in an allow pattern lets redirects through.** With `ls*` allowed, `ls > p6.txt` ran
  and created the file. With the exact patterns above (`ls`, `git status`), `ls > p6.txt` and `ls -la` were
  denied. Allowlist exact commands (list each needed argument form), never `cmd*`.
- Deny the other tools too (`hardened` agent in the script): `execute` (a JS sandbox with no `child_process`,
  verified, but it can call other tools), `subagent`, `webfetch`, `websearch`. The deny took the tools away.
- Fallback if the allowlist proves unreliable: `shell` deny entirely and expose read-only commands through the
  `read`/`glob`/`grep` tools (the design's "dropped guard").

## Q7. Listing models (free flag) and agents (positive)

`output/q7-list.txt`.
- `GET /api/model[?types=chat|decision|image|...]` (default `chat`) returns `{location, data: Model.Info[]}`:
  `id`, `modelID`, `providerID`, `name`, `family`, `type`, `status` (`alpha|beta|deprecated|active`), `enabled`,
  `variants[{id, settings}]`, `limit{context,input?,output}`, `capabilities`, `cost[]`. **Free flag:**
  `cost.length > 0 && cost.every(c => c.input === 0 && c.output === 0)`; paid entries are per million tokens, e.g.
  `{"input":1.1,"output":3.3,"cache":{"read":0.033,"write":1.375}}`. Models from `OPENCODE_CONFIG_CONTENT`
  providers without a `cost` have `cost: []`: unknown, not free.
- Free models in this catalog: `opencode/` `seaglass-alpha-free`, `tidepool-alpha-free`, `hy4-flash-free`,
  `iceman-free`, `flint-40b-free`, `deepseek-v4.1-flash-free`, `nemotron-3.5-super-vl-free`,
  `mimo-v2.6-flash-free`, `nemotron-3.5-lightning-free`, `big-pickle`.
- `enabled: true` and provider `activation: "enabled"` do not prove usable credentials (Amazon Bedrock was listed
  with no AWS credentials). `GET /api/model/default` returns the default model.
- `GET /api/provider`: `{id, name, activation: auto|enabled|disabled, package, settings}`.
- `GET /api/agent` (also `GET /api/agent/{id}`): `{id, name, description, mode, hidden, model?, system?, steps?,
  permissions[], request}`. Built-ins: `build` (primary), `general`, `explore` (subagents), `plan`, and hidden
  `compaction`, `title`, `summary`. Subagent-capable = `mode !== "primary" && !hidden`.
- The catalog is empty for the first request of a location (see "Read this first").

## Other facts found

- v2 tool list sent to models: `edit glob grep question read shell skill subagent webfetch websearch write execute`;
  the system prompt also describes a "Code Mode" (`execute`, `search`, `automation` tools such as scheduled
  jobs). Deny what a subagent must not use.
- A title-generation model call (agent `title`) runs alongside the first turn of every session.
- `POST /api/session/{id}/interrupt` is the cancel route (listed in the spec; only exercised at the end of the `ask` test).
