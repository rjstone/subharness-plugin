# Native-shaped tools per harness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The subharness MCP server shows its tools shaped like each host harness's own subagent tools, picked by a client type we set, then env markers, then `clientInfo`; and the harnesses that passed Phase A are switched on in the generator.

**Architecture:** Split `mcp/src/tools.ts` into core operations (`ops.ts`, behaviour unchanged) and thin per-harness shapes (`mcp/src/shapes/*.ts`) that register tools and translate arguments and results. `client.ts` decides the shape; `server.ts` registers it before connecting when the command line or environment decides, otherwise on the client's `initialized` notification. The template gains a `{client}` placeholder and per-output server extras so each harness's own MCP file names its client type.

**Tech Stack:** TypeScript on Node ≥ 22.18, `@modelcontextprotocol/sdk` 1.32.2, `zod`, `node:test`, esbuild bundle (`mcp/dist/server.js`, committed); template generator (dependency-free TypeScript).

**Spec:** `docs/superpowers/specs/2026-12-04-native-tool-shapes-design.md` (research: `docs/research/2026-12-04-harness-phase-a/`).

## Global Constraints

- Every shape keeps all of subharness's abilities: model choice, read-only reader vs worktree editor, background runs, wait, stop, list, models.
- Every tool description contains the word `opencode`; every tool name matches `^[A-Za-z0-9_-]{1,29}$`; every tool's `inputSchema` JSON is under 5000 bytes.
- `clientInfo` chooses only the shape, never permissions; the agent-type and isolation rules of v0.1 apply unchanged in every shape (only `subharness-reader` runs without a worktree; `subharness-editor` needs one).
- Native features subharness can't honour are refused with a `ToolError` naming the feature, never silently ignored.
- Repo rules (`AGENTS.md`, `CLAUDE.md`): conventional commits straight to `main`; before each push run `bash scripts/ci.sh`, `claude plugin validate .`, `claude plugin validate . --profile directory`; rebuild the bundle after source changes (`npm --prefix mcp run bundle`); never hand-edit generated files; no version bump. Commit footer as given by the coordinator.
- The template (`rjstone/harness-plugin-template`) changes first; subharness takes it with the drift script (`--apply`), never by editing shared files locally.

## Review Focus

1. A client that sends `tools/list` before `initialized` (or never sends `initialized`): it must still get tools, the generic shape, not "method not found". Test in Task 3.
2. `SUBHARNESS_CLIENT_TYPE` / `--client-type` with an unknown or differently cased value (`Gemini`, `vscode`, `claude-code`): harness aliases map to shapes case-insensitively; an unknown value logs a warning and falls back to detection, never crashes. Test in Task 3.
3. A native call that names a native-only agent type (Gemini `codebase_investigator`, Copilot `general-purpose`, Codex `worker`): read-only names map to the reader, anything else gets today's refusal text. Test in Task 4 (`mapAgentType`).
4. Codex and Antigravity use ids from earlier calls (`target`, `ConversationIds`) that may be another window's task or an unknown opencode session: the shape must pass them through to the core ops unchanged so today's ownership and adoption rules apply. Test in Tasks 5 and 8.
5. Long foreground calls in harnesses with short MCP timeouts (Cline 60 s): blocking shapes still move to the background at `SUBHARNESS_FOREGROUND_SECONDS` and their result tells the model which tool to wait with, in that shape's own names. Test in Task 4.

---

### Task 1: Template: `{client}` placeholder and per-output server extras

Repo: `rjstone/harness-plugin-template` (clone at `/home/user/harness-plugin-template`, branch `main`).

**Files:**
- Modify: `scripts/generate.ts` (`VARS`, `mcpServers`, `validateMcp`), `scripts/types.ts` (`StdioServer`, `HttpServer`: optional `targets`)
- Modify: `AGENTS.md` ("`mcp/servers.json`" section)
- Test: `.tests/build.test.ts`

**Interfaces:**
- Produces: in `mcp/servers.json`, `{client}` in any string; per-server `targets?: Partial<Record<'agentPlugins'|'claude'|'antigravity'|'gemini', object>>`.
- `VARS` gains `client?: string`: `gemini: 'gemini'`, `antigravity: 'antigravity'`; `agentPlugins` and `claude` have none.

- [ ] **Step 1: Write the failing tests**

```ts
test('{client} becomes the client type in single-harness files and is left out elsewhere', () => {
  // servers.json: s: {type:'stdio', command:'node', args:['{root}/s.js'], env:{SUBHARNESS_CLIENT_TYPE:'{client}', K:'v'}}
  // gemini-extension.json  -> env {SUBHARNESS_CLIENT_TYPE:'gemini', K:'v'}
  // mcp_config.json        -> env {SUBHARNESS_CLIENT_TYPE:'antigravity', K:'v'}
  // .mcp.json and mcp.json -> env {K:'v'}
});
test('{client} outside env is an error for outputs without a client type', () => {
  // args:['--client-type', '{client}'] -> plan(root).errors matches /\(claude\).*\{client\}/
});
test('targets are merged into one output only and never copied elsewhere', () => {
  // s.targets = {antigravity: {timeoutSeconds: 600, tools: {agent: {eager: true}}}, gemini: {timeout: 600000}}
  // mcp_config.json s -> has timeoutSeconds 600 and tools.agent.eager true
  // gemini-extension.json s -> timeout 600000
  // .mcp.json / mcp.json s -> no timeoutSeconds, no timeout, no tools, no targets key
});
test('targets naming an unknown output is an error', () => { /* targets: {cursor: {}} -> error mentions targets */ });
```

- [ ] **Step 2: Run** `node --test .tests/build.test.ts` — the four new tests FAIL.
- [ ] **Step 3: Implement.** Generalise today's `{data}` env filter: for each placeholder (`{data}`, `{client}`) whose `VARS[t]` value is undefined, drop env entries whose value uses it; any other use is the existing "has no equivalent there" error. Strip `targets` before substitution, then deep-merge `targets[t]` (after substitution) into that output's server object. `validateMcp` rejects `targets` keys outside the four outputs.
- [ ] **Step 4: Run** `bash scripts/ci.sh` — all PASS; `claude plugin validate .` and `--profile directory` pass.
- [ ] **Step 5: Docs.** `AGENTS.md` "`mcp/servers.json`": one bullet for `{client}` (values per output, left out of shared files) and one for `targets`.
- [ ] **Step 6: Commit and push** `feat(generator): {client} placeholder and per-output MCP server extras`.

### Task 2: Core operations split from tool registration (no behaviour change)

**Files:**
- Create: `mcp/src/ops.ts` (everything in today's `tools.ts` except the six `server.registerTool` calls), `mcp/src/shapes/generic.ts`, `mcp/src/shapes/index.ts`
- Modify: `mcp/src/tools.ts` (becomes `registerTools(server, deps, shape = "generic")` that builds ops and calls the shape)
- Test: existing `mcp/test/tools.test.ts` (must pass unchanged), new `mcp/test/shapes.test.ts`

**Interfaces:**
- Produces (`ops.ts`):
  - `export interface AgentArgs { prompt: string; description: string; subagent_type?: string; model?: string; run_in_background?: boolean; isolation?: "worktree"; cwd?: string; max_turns?: number }`
  - `export interface OpResult { text: string; records: TaskRecord[]; background: boolean }` (`text` is today's report text; `background` true when the call returned before the task finished)
  - `export interface Ops { agent(a: AgentArgs, extra: Extra): Promise<OpResult>; sendMessage(a: { task_id: string; message: string; run_in_background?: boolean }, extra: Extra): Promise<OpResult>; wait(a: { task_id: string | string[]; timeout_seconds?: number }, extra: Extra): Promise<OpResult>; stop(a: { task_id: string }): Promise<OpResult>; list(): Promise<OpResult>; models(a: { filter?: string }): Promise<OpResult> }`
  - `export type Extra` = the SDK's `RequestHandlerExtra<ServerRequest, ServerNotification>`
  - `export function createOps(server: McpServer, deps: ToolDeps): Ops`
  - `export function report(rec: TaskRecord, idLabel = "task_id", waitHint = "call wait with this task_id"): string`
  - `export function tool<A>(fn: (a: A, extra: Extra) => Promise<string>)`: wraps a handler, turning `ToolError`/`BackendUnavailable` into `isError` results (today's `tool` + `errorResult`)
  - `export class ToolError`, `export const READER`, `export const EDITOR`
- Produces (`shapes/index.ts`): `export type ShapeId = "generic" | "gemini" | "codex" | "copilot" | "cursor" | "augment" | "devin" | "antigravity" | "cline"`; `export interface Shape { id: ShapeId; register(server: McpServer, ops: Ops, cfg: Config): void }`; `export const SHAPES: Record<ShapeId, Shape>` (only `generic` filled in this task; later tasks add theirs).

- [ ] **Step 1: Write `mcp/test/shapes.test.ts`** with one data-driven test over `Object.values(SHAPES)`: for each, a server registering that shape lists tools whose names match `^[A-Za-z0-9_-]{1,29}$`, whose descriptions contain `opencode`, and whose `JSON.stringify(inputSchema).length < 5000`; plus `generic` lists exactly `agent, send_message, wait, stop, list, models`.
- [ ] **Step 2: Run** `npm --prefix mcp test` — the new test FAILS (no `shapes/index.ts`).
- [ ] **Step 3: Move code.** `ops.ts` gets the handlers' bodies; `shapes/generic.ts` registers the six tools with today's names, schemas and descriptions (add "opencode" to `list`, `stop`, `wait` descriptions if missing) and returns `r.text`.
- [ ] **Step 4: Run** `npm --prefix mcp test` and `npm --prefix mcp run typecheck` — all PASS, `tools.test.ts` untouched.
- [ ] **Step 5: Rebuild the bundle, run `bash scripts/ci.sh`, commit** `refactor(mcp): split core operations from the tool shape`.

### Task 3: Choosing the shape: command line, environment, `clientInfo`

**Files:**
- Create: `mcp/src/client.ts`
- Modify: `mcp/src/server.ts` (`createServer`, `main`), `mcp/src/config.ts` (`clientType?: string` from `SUBHARNESS_CLIENT_TYPE`), `README.md` (configuration table row)
- Test: `mcp/test/client.test.ts`, `mcp/test/server.test.ts`

**Interfaces:**
- Consumes: `ShapeId`, `SHAPES`, `registerTools(server, deps, shape)` from Task 2.
- Produces (`client.ts`):
  - `export function shapeFromName(name: string): ShapeId | undefined` — case-insensitive; accepts shape ids and harness aliases: `claude`, `claude-code` -> generic; `vscode`, `vs-code` -> copilot; `auggie` -> augment; `agy` -> antigravity; `kiro`, `amp` -> generic.
  - `export function shapeFromArgs(argv: string[]): string | undefined` — value of `--client-type X` or `--client-type=X`.
  - `export function shapeFromEnv(env: NodeJS.ProcessEnv): ShapeId | undefined` — markers in this order: `COPILOT_PLUGIN_ROOT` copilot, `GEMINI_CLI` gemini, `CLINE_CONNECTOR_CLI_LAUNCH` cline, `CLAUDECODE` generic.
  - `export function shapeFromClientInfo(name: string | undefined): ShapeId | undefined` — exact names from the spec's Detection list.
  - `export type ShapeSource = "argument" | "environment" | "client" | "default"`.
- `createServer(deps)` gains `deps.argv?: string[]`; it decides with argument (via `shapeFromName`), then `cfg.clientType`, then `shapeFromEnv`; an explicit value `shapeFromName` doesn't know writes `subharness: unknown client type "<v>", detecting instead` to stderr and continues. Decided -> register now. Undecided -> register in `server.server.oninitialized` from `shapeFromClientInfo(server.server.getClientVersion()?.name) ?? "generic"`, and also register `generic` on the first `tools/list` if `initialized` never came (guard so registration happens once). Writes `subharness: tool shape <id> (<source>)` to stderr once.

- [ ] **Step 1: Write failing tests.** `client.test.ts`: each alias, case (`Gemini`, `VSCODE`), unknown (`undefined`), argv forms, env order (`COPILOT_PLUGIN_ROOT` + `CLAUDECODE` -> copilot), exact `clientInfo` names, `hermes-mcp-client` -> augment, `mcp-test-client` -> undefined. `server.test.ts`: (a) client named `codex-mcp-client` with no env lists the codex tool names (until Task 5 lands, assert the shape chosen via an exported `chosenShape(server)` helper returning `{id, source}` = `{codex, client}` and generic tools as fallback); (b) `SUBHARNESS_CLIENT_TYPE=gemini` with client name `codex-mcp-client` -> `{gemini, environment}`; (c) `--client-type nonsense` -> warning on stderr, detection continues; (d) a raw transport that sends `tools/list` without `initialized` gets the generic tools.
- [ ] **Step 2: Run** `npm --prefix mcp test` — new tests FAIL.
- [ ] **Step 3: Implement** `client.ts` and the `server.ts` changes; until a shape exists in `SHAPES`, `registerTools` falls back to `generic` (so this task ships alone).
- [ ] **Step 4: Run** tests and typecheck — PASS.
- [ ] **Step 5: README** configuration table: `SUBHARNESS_CLIENT_TYPE` / `--client-type` row (values, default: detected).
- [ ] **Step 6: Rebuild bundle, ci.sh, commit** `feat(mcp): choose the tool shape from the client type, environment or clientInfo`.

### Task 4: Shared shape helpers, and the Gemini and Cline shapes (blocking spawn tools)

**Files:**
- Create: `mcp/src/shapes/common.ts`, `mcp/src/shapes/gemini.ts`, `mcp/src/shapes/cline.ts`
- Modify: `mcp/src/shapes/index.ts`
- Test: `mcp/test/shapes.test.ts`

**Interfaces:**
- Produces (`common.ts`):
  - `export function mapAgentType(name: string | undefined, editing: boolean): { subagent_type: string; isolation?: "worktree" }` — undefined or one of `explore`, `subagent_explore`, `research`, `codebase_investigator`, `generalist`, `general-purpose`, `subagent_general`, `subharness-reader` -> reader (unless `editing`); `subharness-editor` or `editing` -> editor with worktree; anything else passed through so `ops.agent` gives today's refusal.
  - `export function registerCompanions(server, ops, cfg, names: Partial<Record<"wait"|"stop"|"list"|"models", string>>)` — the generic `wait`/`stop`/`list`/`models` under the given names (default the generic names), for shapes whose harness lacks them.
- Gemini `invoke_agent{agent_name: string, prompt: string, model?: string, isolation?: "worktree", run_in_background?: boolean}`; `description` = first 5 words of `prompt`. Result text: `Subagent '<agent_name>' finished.\nTermination Reason: <status>\nResult:\n<report>` for a finished task; when moved to the background, today's text with `waitHint` naming `wait`.
- Cline `spawn_agent{systemPrompt: string, task: string, model?: string, run_in_background?: boolean}`; prompt = `systemPrompt + "\n\n" + task`; reader only (Cline subagents can't edit through subharness in v0.1: no isolation parameter).

- [ ] **Step 1: Failing tests:** `mapAgentType` table (Review Focus 3); Gemini `invoke_agent` with `agent_name: "codebase_investigator"` runs the reader on the fake backend and the text starts `Subagent 'codebase_investigator' finished.`; `agent_name: "browser_agent"` -> isError with today's refusal wording; with `SUBHARNESS_FOREGROUND_SECONDS=1` and a slow fake run, the Gemini and Cline results contain `wait` and a task id (Review Focus 5); Cline prompt joins `systemPrompt` and `task`; both shapes list `wait`, `stop`, `list`, `models`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** tests + typecheck — PASS (the size/name/description test covers the new shapes automatically).
- [ ] **Step 5: Rebuild bundle, ci.sh, commit** `feat(mcp): Gemini CLI and Cline tool shapes`.

### Task 5: Codex shape

**Files:** Create `mcp/src/shapes/codex.ts`; modify `shapes/index.ts`; test `mcp/test/shapes.test.ts`.

**Interfaces:** consumes `Ops`, `mapAgentType`, `report`. Tools (Codex v1 names; ids are task ids):
- `spawn_agent{message: string, agent_type?: string, model?: string, isolation?: "worktree"}` — always background; returns `{"agent_id": "<task id>", "nickname": "<description>"}` as JSON text.
- `send_input{target: string, message: string}` -> `ops.sendMessage` in the background; returns `{"agent_id": ...}`.
- `wait_agent{targets: string[], timeout_ms?: number}` (default 30000) -> `ops.wait` with `timeout_seconds = timeout_ms / 1000`; returns JSON `{"status": {"<id>": "<status>"}, "timed_out": <bool>}` followed by the reports of finished tasks.
- `close_agent{target: string}` -> `ops.stop`. `list_agents{}` -> `ops.list`. `models{filter?}`.

- [ ] **Step 1: Failing tests:** spawn returns parsable JSON with `agent_id` matching the task in `list`; `wait_agent` on a finished and a running task reports both statuses and `timed_out: true` when one is still running; `send_input` with an id owned by another live window returns today's ownership error unchanged (Review Focus 4); `close_agent` stops a running fake task.
- [ ] **Steps 2-4:** run (FAIL), implement, run tests + typecheck (PASS).
- [ ] **Step 5: Rebuild bundle, ci.sh, commit** `feat(mcp): Codex tool shape`.

### Task 6: Copilot CLI / VS Code shape

**Files:** Create `mcp/src/shapes/copilot.ts`; modify `shapes/index.ts`; test `mcp/test/shapes.test.ts`.

**Interfaces:**
- `task{description: string, prompt: string, agent_type?: string, model?: string, mode?: "sync" | "background", isolation?: "worktree"}` (`mode` default `sync`).
- `read_agent{agent_id: string, wait?: boolean, timeout?: number}` (`timeout` seconds, default 30, max 180; `wait: false` -> `timeout_seconds` of 0.001, i.e. status now).
- `write_agent{agent_id: string, message: string}` -> `ops.sendMessage` in the background.
- `list_agents{include_completed?: boolean}` (default false: only queued and running lines of `ops.list`, plus the agent-types line).
- `stop_agent{agent_id: string}`, `models{filter?}`.
- Every report's id label is `agent_id`, wait hint `call read_agent with this agent_id`.

- [ ] **Step 1: Failing tests:** `mode: "background"` returns at once with `agent_id: <id>`; `read_agent` with `wait: false` on a running task returns status running without waiting; `list_agents` hides finished tasks unless `include_completed`; `agent_type: "explore"` runs the reader; `agent_type: "rubber-duck"` is refused.
- [ ] **Steps 2-4:** run (FAIL), implement, run (PASS).
- [ ] **Step 5: Rebuild bundle, ci.sh, commit** `feat(mcp): Copilot CLI and VS Code tool shape`.

### Task 7: Cursor, Augment and Devin shapes (harnesses that read `.mcp.json`)

**Files:** Create `mcp/src/shapes/cursor.ts`, `augment.ts`, `devin.ts`; modify `shapes/index.ts`; test `mcp/test/shapes.test.ts`.

**Interfaces:**
- Cursor `Task{description, prompt, subagent_type?, model?, resume?: string, run_in_background?: boolean, isolation?: "worktree"}` — `resume` set -> `ops.sendMessage({task_id: resume, message: prompt})`; `attachments` not offered. Companions via `registerCompanions` (generic names).
- Augment `agent{prompt, description, subagent_type, model?, run_in_background?, resume?: string, isolation?: "worktree"}` (`subagent_type` required, as native); `get-subagent-result{agent_id, wait?: boolean, timeout?: number}` (seconds, 0-300); `steer-subagent{agent_id, message}` -> `ops.sendMessage`; companions `stop`, `list`, `models`. Background text: `Agent started in background.\nAgent ID: <id>\n...Use get-subagent-result to retrieve full results, or steer-subagent to send it messages.`
- Devin `run_subagent{title, prompt, profile?, is_background?: boolean, resume?: string, model?: string, isolation?: "worktree"}` (`title` -> description, `profile` -> `mapAgentType`); `read_subagent{agent_id, block?: boolean, timeout?: number}` (default 30, max 600); companions `stop`, `list`, `models`. Background text `Background subagent started (agent_id=<id>).`

- [ ] **Step 1: Failing tests:** for each shape, a background start then the shape's read tool returns the finished report; Cursor `resume` and Augment `resume` continue the same task id; Devin `profile: "subagent_explore"` runs the reader; Augment `subagent_type: "plan"` maps to the reader and `"general-purpose"` with `isolation: "worktree"` maps to the editor.
- [ ] **Steps 2-4:** run (FAIL), implement, run (PASS).
- [ ] **Step 5: Rebuild bundle, ci.sh, commit** `feat(mcp): Cursor, Augment and Devin tool shapes`.

### Task 8: Antigravity shape

**Files:** Create `mcp/src/shapes/antigravity.ts`; modify `shapes/index.ts`; test `mcp/test/shapes.test.ts`.

**Interfaces:**
- `invoke_subagent{Subagents: [{TypeName: string, Role: string, Prompt: string, Workspace?: "inherit" | "branch", Model?: string}]}` (1-8 entries) — each entry starts one background task: `inherit` -> reader, `branch` -> editor with worktree; `Role` -> description. `Workspace: "share"` is not in the enum; a `TypeName` the reader/editor mapping refuses fails that entry only, reported per entry. Returns one line per entry: `<TypeName>: conversation id <task id>` or `<TypeName>: refused: <reason>`.
- `send_message{Recipient: string, Message: string}` -> `ops.sendMessage` (background); `@children` is refused with "name a conversation id".
- `manage_subagents{Action: "list" | "kill" | "kill_all", ConversationIds?: string[]}` — `list` -> `ops.list`; `kill` -> `ops.stop` per id; `kill_all` -> stop every running task this server owns.
- `wait{task_id, timeout_seconds?}` (generic, since Antigravity's re-wake can't reach an MCP server) and `models`.

- [ ] **Step 1: Failing tests:** two entries (one `inherit`, one `branch` in a git fixture) start a reader and an editor; an entry with an unknown `TypeName` is refused while the other starts; `manage_subagents` `kill` stops a running task and passes an unknown id through to today's error (Review Focus 4); `kill_all` leaves another live window's tasks alone.
- [ ] **Steps 2-4:** run (FAIL), implement, run (PASS).
- [ ] **Step 5: Rebuild bundle, ci.sh, commit** `feat(mcp): Antigravity tool shape`.

### Task 9: Switch the harnesses on, wire the client type, docs, live check

**Files:**
- Apply the template (Task 1) with the drift script; modify `plugin.config.json` (`harnesses`: `agentPlugins`, `gemini`, `antigravity`, `cursor` true), `mcp/servers.json`
- Modify: `README.md` (install table), `skills/subharness/SKILL.md`, `TODO.md`, `docs/research/2026-12-03-harness-subagents.md` (correct the Gemini row: one `invoke_agent` tool), design doc `docs/superpowers/specs/2026-12-03-subharness-design.md` ("Changes during the build": one bullet pointing at the new spec)
- Generated by `node scripts/build.ts`: `plugin.json`, `mcp.json`, `gemini-extension.json`, `.antigravity-plugin/plugin.json`, `mcp_config.json`, `.cursor-plugin/plugin.json`

**Interfaces:** consumes `{client}` and `targets` (Task 1), the shape tool names (Tasks 2-8).

- [ ] **Step 1: Pull the template:** `d=$(mktemp -d) && git clone -q --depth 1 -b maintenance https://github.com/rjstone/harness-plugin-template "$d" && bash "$d/scripts/template-drift.sh" --apply`; review the diff; `bash scripts/ci.sh` passes.
- [ ] **Step 2: `mcp/servers.json`:** add `"SUBHARNESS_CLIENT_TYPE": "{client}"` to `env`; add `targets.antigravity = {timeoutSeconds: 600, tools: {invoke_subagent: {eager: true}, send_message: {eager: true}, manage_subagents: {eager: true}, wait: {eager: true}, models: {eager: true}}}` and `targets.gemini = {timeout: 600000}`.
- [ ] **Step 3: Turn the four switches on, run `node scripts/build.ts`, then `--check`.** Expected: `gemini-extension.json` env has `SUBHARNESS_CLIENT_TYPE: "gemini"` and no `SUBHARNESS_STATE_DIR`; `mcp_config.json` has `antigravity`, the eager tools and `timeoutSeconds: 600`; `.mcp.json` and `mcp.json` have neither.
- [ ] **Step 4: Live check without accounts** (as in Phase A, minimal env, throwaway HOME): Gemini (`GEMINI_CLI_TRUST_WORKSPACE=true gemini extensions install <copy> --consent`, then `gemini -p hi` with a dummy key) and Codex (`codex plugin marketplace add <copy>`, `codex plugin add subharness@subharness`, `codex app-server` + `mcpServerStatus/list`) list the gemini and codex tool names. Record the output in `docs/research/2026-12-04-harness-phase-a/README.md` ("Phase B live check").
- [ ] **Step 5: README.** Install table, one row per harness: Claude Code (tested), Gemini CLI, Antigravity, Codex, Copilot CLI, Kiro (install tested; runtime needs an account for Antigravity, Copilot, Kiro), Cursor, Augment, Devin, VS Code (untested), Cline, Amp (manual, existing section). Commands from `AGENTS.md` "Install commands"; Gemini notes `GEMINI_CLI_TRUST_WORKSPACE=true` for non-interactive installs; Augment notes enabling `subharness@subharness` in `enabledPlugins`. A short "Tool names by harness" table from the spec's Shapes table.
- [ ] **Step 6: Skill.** `skills/subharness/SKILL.md` names no tool: "the subharness tools (named like your harness's own subagent tools: for example `agent`, `invoke_agent`, `spawn_agent` or `task`)"; bump its `metadata.version` minor.
- [ ] **Step 7: TODO.md:** mark native shapes and the enabling item done for the harnesses covered; keep "confirm `clientInfo` for Cursor, Antigravity, Copilot, Kiro, Devin, Amp with a logged-in probe" open.
- [ ] **Step 8: ci.sh, both validate profiles, commit and push** `feat: native tool shapes and install outputs for Gemini, Antigravity, Codex, Copilot, VS Code, Kiro and Cursor`.
