# subharness v0.1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Claude Code plugin whose local MCP server starts read-only or worktree subagents on any opencode model through a private `opencode serve`, with Agent-tool-like tools.

**Architecture:** A Node MCP server (stdio) in `mcp/`, bundled by esbuild into one committed file `mcp/dist/server.js`. It keeps a persisted task registry, drives opencode v2 through a `Backend` interface (one implementation, `OpencodeBackend`, talking to a private `opencode serve` it starts), and watches each run with pure guard logic. The plugin manifests stay generated from `plugin.config.json` by the template's generator.

**Tech Stack:** Node ≥ 22.18 (type stripping), TypeScript, `@modelcontextprotocol/sdk` 1.32.x, `@opencode/sdk` 2.4.x, `zod` 4.x, esbuild 0.28.x, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-03-subharness-design.md`. Harness facts: `docs/research/2026-12-03-harness-subagents.md`.

## Global Constraints

- Plugin `name` is `subharness` (repo `subharness-plugin`); version `0.1.0`, written only in `plugin.config.json`.
- v1 ships to **Claude Code only**: every other `harnesses` flag is `false`.
- v0.1 launches the local bundle: `node {root}/mcp/dist/server.js`. No npm publish job.
- Never edit generated files by hand (`.claude-plugin/*`, `.mcp.json`, root `package.json`, `cliff.toml`, workflows); change `plugin.config.json` or inputs and run `node scripts/build.ts`.
- Don't modify template-shared files (`scripts/build.ts`, `generate.ts`, `types.ts`, `frontmatter.ts`, `.tests/build.test.ts`, root `tsconfig.json`, `CLAUDE.md`, workflow callers).
- Read-only by default; editing only with `isolation: "worktree"`; nothing edits the host's working tree.
- No secrets or personal paths in any file. Provider keys stay in opencode's own auth.
- Conventional commits, straight to `main`. Before each commit: `bash scripts/ci.sh`, `claude plugin validate .`, `claude plugin validate . --profile directory`.
- Credit `aashahin/claude-opencode-delegate` (MIT) and `PacAnimal/opencode-subagent-for-claude` (MIT) in the README for ported code and ideas.

## Review Focus

1. A host cuts off a foreground call (60 s in Kimi/Cline): the task keeps running and `wait` later returns its result (test in Task 9).
2. `opencode` is missing or fails to start: every tool returns a clear error naming `SUBHARNESS_OPENCODE_BIN`, and the MCP server stays up (test in Task 5).
3. `isolation: "worktree"` outside a git work tree: refused with a message; a read-only run in the same folder still works (test in Task 7).
4. The MCP server restarts mid-run: the task is `interrupted` in `list`, and `send_message` resumes it (test in Task 4 and Task 9).
5. Two subharness servers and the user's own opencode at once: each private server gets its own port and state directory (test in Task 5).

---

### Task 1: Spikes against real opencode 2.4

Answers the design's open questions before any backend code. Use the `opencode-dev:opencode-api`, `opencode-dev:opencode-cli` and `opencode-dev:opencode-build` skills; confirm against `opencode serve` running locally.

**Files:**
- Create: `docs/research/2026-12-03-opencode-spikes.md`
- Create: `docs/research/spikes/` (throwaway scripts, committed for reference)

**Interfaces:**
- Produces: a note with one section per question, each with the exact request (endpoint or SDK call, body fields) or env var that works, verified by a script in `docs/research/spikes/`:
  1. Prompt with a chosen `provider/model`, variant and agent (fields, or session-level fallback).
  2. Environment variables that move a server's data/state/log/db away from the user's while keeping the user's config and auth; whether two servers conflict without them.
  3. Injecting extra agents with permissions (e.g. `OPENCODE_CONFIG_CONTENT`), and precedence over the user's config.
  4. Sessions in two different directories running concurrently on one server.
  5. Events: which event types and fields give step count, file edits, compactions, text, idle, errors.
  6. Permission syntax for "bash: allow only these command patterns, deny the rest; deny edit/write", and proof that a denied command is blocked.
  7. How to list models (with free/paid flag) and agents.

- [ ] **Step 1:** Write and run one script per question in `docs/research/spikes/` (Node, using `@opencode/sdk@2.4.x` or `fetch`), using a free model (e.g. `opencode/` free tier as listed by `opencode models`).
- [ ] **Step 2:** Record each answer in the note with the exact fields and the script's output excerpt.
- [ ] **Step 3:** Where a capability is missing, write the fallback the design names (server-side `max_turns`, session-level model, dropped guard) into the note.
- [ ] **Step 4: Commit** `git add docs/research && git commit -m "docs: opencode v2 spike results"`

### Task 2: Plugin identity and MCP package scaffold

**Files:**
- Modify: `plugin.config.json` (name `subharness`, displayName `subharness`, version `0.1.0`, description, shortDescription `Subagents on any model`, keywords, URLs to `rjstone/subharness-plugin`, harnesses: `claude: true`, all others `false`)
- Delete: `skills/example/`
- Create: `mcp/servers.json` — `{"servers":{"subharness":{"type":"stdio","command":"node","args":["{root}/mcp/dist/server.js"],"env":{"SUBHARNESS_STATE_DIR":"{data}"}}}}`
- Create: `mcp/package.json` (name `subharness-mcp`, private, `"type":"module"`, `bin: {"subharness-mcp":"dist/server.js"}`, deps `@modelcontextprotocol/sdk`, `@opencode/sdk`, `zod`; devDeps `esbuild`, `typescript`, `@types/node`; scripts `test` = `node --test test/*.test.ts`, `typecheck` = `tsc -p .`, `bundle` = `node scripts/bundle.mjs`, `bundle:check` = `node scripts/bundle.mjs --check`), `mcp/package-lock.json`
- Create: `mcp/tsconfig.json` (same compiler options as root, `include: ["src", "test"]`)
- Create: `mcp/scripts/bundle.mjs` (esbuild: `src/server.ts` → `dist/server.js`, platform node, format esm, target node22, banner `#!/usr/bin/env node`; `--check` bundles to a temp file and exits 1 if it differs)
- Create: `mcp/src/server.ts` (entry: `McpServer` named `subharness`, stdio transport, no tools yet)
- Create: `mcp/dist/server.js` (generated by `bundle`, committed)
- Modify: `scripts/ci.sh` (after the template's three checks: `npm --prefix mcp ci --silent`, `npm --prefix mcp test`, `npm --prefix mcp run typecheck`, `npm --prefix mcp run bundle:check`)
- Modify: `README.md` (what it is, Claude Code install, requirements: Node ≥ 22.18 and opencode v2; credits)
- Test: `mcp/test/server.test.ts`

**Interfaces:**
- Produces: `createServer(deps?: Partial<Deps>): McpServer` exported from `mcp/src/server.ts`; the module runs `main()` only when executed directly.

- [ ] **Step 1: Write the failing test** `server starts and lists no tools`: connect an MCP `Client` to `createServer()` over an in-memory transport pair; `listTools()` returns `[]`; server info name is `subharness`.
- [ ] **Step 2: Run** `npm --prefix mcp test` → FAIL (module missing).
- [ ] **Step 3: Implement** the files above; `node scripts/build.ts`.
- [ ] **Step 4: Run** `bash scripts/ci.sh`, `claude plugin validate .`, `claude plugin validate . --profile directory` → all pass; `.mcp.json` contains `${CLAUDE_PLUGIN_ROOT}/mcp/dist/server.js` and `${CLAUDE_PLUGIN_DATA}`.
- [ ] **Step 5: Commit** `feat: subharness plugin identity and MCP server scaffold`

### Task 3: Configuration

**Files:**
- Create: `mcp/src/config.ts`
- Test: `mcp/test/config.test.ts`

**Interfaces:**
- Produces: `loadConfig(env: Record<string, string | undefined>, platform?: NodeJS.Platform, home?: string): Config`

```ts
type ServerMode = { kind: "private" } | { kind: "shared" } | { kind: "url"; url: string };
interface Config {
  server: ServerMode;            // SUBHARNESS_SERVER: "private" (default) | "shared" | http(s) URL
  opencodeBin: string;           // SUBHARNESS_OPENCODE_BIN, default "opencode"
  defaultModel?: string;         // SUBHARNESS_MODEL
  readModel?: string;            // SUBHARNESS_READ_MODEL
  foregroundSeconds: number;     // SUBHARNESS_FOREGROUND_SECONDS, default 45
  idleTimeoutSeconds: number;    // SUBHARNESS_IDLE_TIMEOUT, default 900, 0 = off
  hardTimeoutSeconds: number;    // SUBHARNESS_TIMEOUT, default 0 = off
  loopCompactions: number;       // SUBHARNESS_LOOP_COMPACTIONS, default 2
  stallSteps: number;            // SUBHARNESS_STALL_STEPS, default 40
  readSteps: number;             // SUBHARNESS_READ_STEPS, default 30
  maxNudges: number;             // SUBHARNESS_MAX_NUDGES, default 4
  maxTasks: number;              // SUBHARNESS_MAX_TASKS, default 4
  lowPriority: boolean;          // SUBHARNESS_LOW_PRIORITY, default true
  maxOutputChars: number;        // SUBHARNESS_MAX_OUTPUT, default 40000
  preferredProviders: string[];  // SUBHARNESS_PREFERRED_PROVIDERS, comma list
  stateDir: string;              // see below
}
```

`stateDir`: `SUBHARNESS_STATE_DIR` if set and not an unexpanded `${...}`; else `$XDG_STATE_HOME/subharness`, else `~/.local/state/subharness`; on win32 `%LOCALAPPDATA%\subharness`.

- [ ] **Step 1: Write failing tests:** defaults with empty env (each default value above); `SUBHARNESS_SERVER=http://h:4096` → `{kind:"url", url:"http://h:4096"}`; `SUBHARNESS_SERVER=bogus` throws naming the variable; `SUBHARNESS_FOREGROUND_SECONDS=abc` throws; `SUBHARNESS_STATE_DIR="${CLAUDE_PLUGIN_DATA}"` falls back to the XDG path; win32 with `LOCALAPPDATA` → `<LOCALAPPDATA>\subharness`.
- [ ] **Step 2: Run** `npm --prefix mcp test` → FAIL.
- [ ] **Step 3: Implement** `loadConfig`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(mcp): environment configuration`

### Task 4: Task registry and concurrency limiter

**Files:**
- Create: `mcp/src/registry.ts`, `mcp/src/limiter.ts`
- Test: `mcp/test/registry.test.ts`, `mcp/test/limiter.test.ts`

**Interfaces:**
- Produces:

```ts
type TaskStatus = "queued" | "running" | "completed" | "failed" | "interrupted" | "stopped";
interface TaskRecord {
  id: string;                      // opencode session id
  description: string;
  agent: string; model?: string; cwd: string;
  mode: "read" | "edit";
  worktree?: { path: string; branch: string };
  status: TaskStatus;
  createdAt: number; finishedAt?: number;
  result?: string; error?: string;
  counters: { steps: number; edits: number; compactions: number; nudges: number };
}
class TaskRegistry {
  static load(file: string, now?: () => number): TaskRegistry; // missing/corrupt file → empty
  get(id: string): TaskRecord | undefined;
  upsert(rec: TaskRecord): void;    // saves atomically (write temp, rename)
  list(): TaskRecord[];             // newest first
  markRunningInterrupted(): number; // on startup; returns count
  prune(maxAgeMs?: number): number; // default 7 days, finished tasks only
}
class Limiter { constructor(max: number); run<T>(fn: () => Promise<T>, onQueued?: () => void): Promise<T>; get active(): number; get queued(): number; }
```

- [ ] **Step 1: Write failing tests:** upsert then `load` from the same file returns the record; corrupt JSON loads empty without throwing; `markRunningInterrupted` turns `running` and `queued` into `interrupted` and persists; `prune` removes a `completed` task 8 days old, keeps a 6-day one and keeps any `running`; Limiter with max 2 runs 2 at once, calls `onQueued` for the third, and starts it when one finishes.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(mcp): persisted task registry and limiter`

### Task 5: Backend interface and OpencodeBackend

**Files:**
- Create: `mcp/src/backend.ts` (types only), `mcp/src/opencode.ts`, `mcp/src/process.ts` (spawn with low priority and own process group; kill group)
- Test: `mcp/test/opencode.test.ts` (against `mcp/test/fake-opencode.ts`, an HTTP stub of the endpoints Task 1 recorded), `mcp/test/opencode.live.test.ts` (skipped unless `SUBHARNESS_LIVE=1`)

**Interfaces:**
- Consumes: `Config` (Task 3); endpoint and field names from the Task 1 note.
- Produces:

```ts
type BackendEvent =
  | { type: "step" } | { type: "edit"; path: string } | { type: "compaction" }
  | { type: "text"; delta: string } | { type: "idle" } | { type: "error"; message: string };
interface ModelInfo { id: string; provider: string; name: string; free: boolean; variants: string[] }
interface Backend {
  start(): Promise<void>;                 // idempotent; private mode spawns the server
  stop(): Promise<void>;                  // kills the private server's process group
  createSession(o: { cwd: string; title: string }): Promise<string>;
  prompt(id: string, o: { text: string; agent: string; model?: string }): Promise<void>;
  events(id: string, signal: AbortSignal): AsyncIterable<BackendEvent>;
  lastReply(id: string): Promise<string>;
  interrupt(id: string): Promise<void>;
  models(): Promise<ModelInfo[]>;
  agents(): Promise<string[]>;
}
class OpencodeBackend implements Backend { constructor(cfg: Config, extraAgents: Record<string, unknown>, spawnImpl?: typeof spawn); readonly baseUrl?: string; readonly serverStateDir?: string; }
class BackendUnavailable extends Error {}  // message names SUBHARNESS_OPENCODE_BIN or the URL
```

Private mode: free local port, server state under `<cfg.stateDir>/opencode-<pid>` via the env vars from Task 1, extra agents injected as Task 1 found, `nice`/priority when `cfg.lowPriority`. Shared/url modes: no spawn.

- [ ] **Step 1: Write failing tests:** with the fake server, `createSession`/`prompt`/`events`/`lastReply`/`interrupt` hit the recorded endpoints with the recorded fields; `models()` marks free models; two backends built from configs with different `stateDir` get different `serverStateDir` and ports (Review Focus 5); a nonexistent `opencodeBin` makes `start()` reject with `BackendUnavailable` whose message contains `SUBHARNESS_OPENCODE_BIN` (Review Focus 2); `stop()` leaves no child process.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm --prefix mcp test` → PASS; `SUBHARNESS_LIVE=1 npm --prefix mcp test` with a free model → PASS.
- [ ] **Step 5: Commit** `feat(mcp): opencode backend with private server`

### Task 6: Plugin agents and read-only enforcement

**Files:**
- Create: `mcp/src/agents.ts`
- Test: `mcp/test/agents.test.ts`, `mcp/test/agents.live.test.ts` (`SUBHARNESS_LIVE=1`)

**Interfaces:**
- Produces: `READ_ONLY_COMMANDS: readonly string[]` (patterns per Task 1's syntax: `grep *`, `rg *`, `ls *`, `cat *`, `head *`, `tail *`, `wc *`, `find *` without `-exec`/`-delete`, `git log *`, `git diff *`, `git show *`, `git status *`); `pluginAgents(): Record<"subharness-reader" | "subharness-editor", unknown>` in opencode agent-config shape. Reader: edit/write denied, bash allowlist only, prompt tells it to read whole files once and answer when it can. Editor: edit/write/bash allowed (it only ever runs in a worktree), prompt: change only what the brief asks, never commit.

- [ ] **Step 1: Write failing tests:** reader config denies edit and write; every `READ_ONLY_COMMANDS` entry is allowed and the bash default is deny; no entry matches `rm`, `>`, `git commit`, `git push`, `find -delete`. Live test: a reader run asked to `touch x` leaves no `x` in a temp dir (design: "a denied command is actually blocked").
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** unit tests → PASS; live test → PASS.
- [ ] **Step 5: Commit** `feat(mcp): read-only and editor agents`

### Task 7: Project directory and worktrees

**Files:**
- Create: `mcp/src/project.ts`, `mcp/src/worktree.ts`
- Test: `mcp/test/project.test.ts`, `mcp/test/worktree.test.ts` (temp git repos)

**Interfaces:**
- Produces: `resolveProjectDir(argCwd: string | undefined, roots: string[], processCwd: string): string | undefined` (order: arg, first root as path from `file://` URI, process cwd if it exists); `isGitWorkTree(dir: string): Promise<boolean>`; `createWorktree(repoDir: string, stateDir: string, taskId: string): Promise<{ path: string; branch: string }>` (branch `subharness/<first 12 chars of taskId>`, path `<stateDir>/worktrees/<taskId>`, from HEAD); `changedFiles(worktreePath: string): Promise<string[]>`.

- [ ] **Step 1: Write failing tests:** arg beats roots beats cwd; `file:///tmp/x` root → `/tmp/x`; nothing usable → `undefined`; worktree in a temp repo exists on the new branch and `changedFiles` reports an added file; `isGitWorkTree` false for a plain temp dir (Review Focus 3).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** with `git` via `execFile`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(mcp): project directory and worktrees`

### Task 8: Run guards

Ports the guard rules of opencode-delegate as pure logic.

**Files:**
- Create: `mcp/src/guards.ts`
- Test: `mcp/test/guards.test.ts`

**Interfaces:**
- Consumes: `BackendEvent` (Task 5), `Config` (Task 3).
- Produces: `class RunMonitor { constructor(cfg: Config, mode: "read" | "edit", maxTurns?: number); observe(ev: BackendEvent, now: number): Verdict; nudged(): void; get counters(): TaskRecord["counters"] }`, `type Verdict = { kind: "ok" } | { kind: "nudge"; message: string; reason: "loop" | "stall" | "read-budget" } | { kind: "stop"; reason: "looping" | "stalled" | "over-budget" | "max-turns" | "idle" | "timeout" }`; `checkTime(now: number): Verdict` for idle and hard timeouts.

Rules (defaults from Config): edit mode, `loopCompactions` compactions without an edit → nudge (loop); edit mode, `stallSteps` steps without an edit → nudge (stall); read mode, `readSteps` steps → nudge (read-budget); nudges beyond `maxNudges` → stop with the matching reason; `maxTurns` steps → stop `max-turns`; an edit resets the loop and stall counts.

- [ ] **Step 1: Write failing tests** for each rule above with small thresholds (e.g. stallSteps 3), including reset on edit, the nudge budget, read mode never stall-nudged, and `checkTime` idle at `idleTimeoutSeconds` and off at 0.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(mcp): run guards`

### Task 9: Runner and MCP tools

**Files:**
- Create: `mcp/src/runner.ts`, `mcp/src/models.ts`, `mcp/src/tools.ts`
- Modify: `mcp/src/server.ts` (wire deps: config, registry, limiter, backend, register tools; on startup `markRunningInterrupted` and `prune`; stop backend on exit)
- Test: `mcp/test/models.test.ts`, `mcp/test/tools.test.ts` (MCP client against `createServer` with a fake `Backend`)

**Interfaces:**
- Consumes: everything above.
- Produces:
  - `resolveModel(query: string, models: ModelInfo[], preferred: string[]): { id: string } | { candidates: string[] } | { none: true }` — exact id wins; otherwise tokens match name/id with dashes and dots equal (`opus 5.5` finds `claude-opus-5-5`); versions must match exactly; several providers → preferred order, then the maker's own provider; still ambiguous → candidates; `#variant` suffix kept.
  - `runTask(deps: RunDeps, rec: TaskRecord, text: string, signal: AbortSignal): Promise<TaskRecord>` — prompt, consume events through `RunMonitor`, nudge by prompting the same session, stop by `interrupt`, finish with `lastReply` truncated to `maxOutputChars`, worktree `changedFiles` appended for edit mode.
  - Tools (zod schemas, descriptions written for a model):
    - `agent { prompt: string; description: string; subagent_type?: string (default "subharness-reader", or "subharness-editor" when isolation is set and no type given); model?: string; run_in_background?: boolean; isolation?: "worktree"; cwd?: string; max_turns?: number }`
    - `send_message { task_id: string; message: string; run_in_background?: boolean }` (unknown id is adopted as an opencode session)
    - `wait { task_id: string | string[]; timeout_seconds?: number }` (capped at `foregroundSeconds`)
    - `stop { task_id: string }`, `models { filter?: string }`
    - `list {}`: tasks (newest first, with status and worktree) plus available agent types (`backend.agents()` plus the two plugin agents)
  - Foreground calls send MCP progress notifications every 10 s and, after `foregroundSeconds`, return `{task_id, status:"running"}` with the text "Moved to the background; call wait with this task_id."
  - Results are text: the report, then a line `task_id: <id> | status | steps/edits/compactions/nudges | worktree <path> (<branch>)`.

- [ ] **Step 1: Write failing tests:**
  - `resolveModel`: exact, loose, ambiguous → candidates, unknown → none, `#high` preserved.
  - `agent` foreground with a fake backend finishing at once returns the report and `status: completed`.
  - With `SUBHARNESS_FOREGROUND_SECONDS=1` and a backend that takes 3 s, `agent` returns the background line; `wait` later returns the report (Review Focus 1).
  - `run_in_background: true` returns a task id at once; `list` shows it.
  - `isolation: "worktree"` in a non-git dir returns an error text, and a read-only `agent` in the same dir succeeds (Review Focus 3).
  - A registry file with a `running` task + new server → `list` shows `interrupted`; `send_message` to it prompts the same session id (Review Focus 4).
  - Backend `start` rejecting `BackendUnavailable` → `agent` returns an error text naming `SUBHARNESS_OPENCODE_BIN`, and `list` still works (Review Focus 2).
  - A fifth task with `SUBHARNESS_MAX_TASKS=4` shows `queued`.
  - `stop` on a running task calls `interrupt` and returns partial text with `status: stopped`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm --prefix mcp test` → PASS; `npm --prefix mcp run bundle` then `bash scripts/ci.sh` → PASS.
- [ ] **Step 5: Commit** `feat(mcp): subagent tools`

### Task 10: Skill, docs and Claude Code acceptance

**Files:**
- Create: `skills/subharness/SKILL.md` (`name: subharness`, `description: Use when ...` naming delegating to other models, free opencode models, second opinions, parallel grunt work; `metadata.version: "0.1.0"`; body: when to delegate, self-contained briefs, read-only vs `isolation: "worktree"`, choosing a model with `models` (free/cheap for grunt work), `wait`/`send_message`/`stop`, reviewing and merging a worktree)
- Modify: `README.md` (tools table, env vars table from Task 3, server modes, credits), `TODO.md` (npx/npm publish; enabling harnesses in the research order; host agent translation; direct tree edits)
- Create: `docs/acceptance/2026-12-03-claude-code.md` (results)

- [ ] **Step 1:** `node scripts/build.ts`; `bash scripts/ci.sh`; both `claude plugin validate` profiles → pass.
- [ ] **Step 2: Acceptance in Claude Code** (`claude --plugin-dir .` in a scratch git repo), recording each result in the acceptance note: read-only `agent` on a free model answers a question about the repo; a reader asked to delete a file leaves it in place; `isolation: "worktree"` editor makes a change in a worktree and the result lists the file; `run_in_background` + `wait`; `send_message` follow-up; `stop`; `models` lists free models; restart Claude Code mid-run → `interrupted`, then `send_message` resumes.
- [ ] **Step 3:** Fix anything that failed (with a test), re-run.
- [ ] **Step 4: Commit** `feat: subharness skill and v0.1 docs`
- [ ] **Step 5: Release:** `bash scripts/release.sh 0.1.0`, commit `chore(release): v0.1.0`, push `main` (the workflow tags it).
