# Shell modes, role/worktree parameters and setup skill Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Editors get a usable shell (OS-sandboxed by default on the private server), can work in `cwd` or a
worktree and commit; readers can review SDD work; a setup skill checks the machine.

**Architecture:** `config.ts` parses the new settings; `agents.ts` builds rules per shell mode; a new
`sandbox.ts` owns the sandbox-plugin config file, the per-worktree git paths and the status probe;
`opencode.ts` injects the plugin; `ops.ts` resolves role/worktree/shell per server kind; shapes expose the
parameters.

**Tech Stack:** TypeScript (Node ≥ 22.18, erasable syntax), node:test, zod, opencode 2.4.5,
`opencode-sandbox` (npm, unpinned).

**Spec:** `docs/superpowers/specs/2026-12-08-shell-modes-design.md` and
`docs/research/spikes/output/q9-findings.md` (both on `maintenance`).

## Global Constraints

- Code on a feature branch from `main` (`claude/charming-maxwell-u5chcp`); this plan stays on `maintenance`.
- Before each commit in the code repo: `bash scripts/ci.sh` (from repo root). Rebuild the bundle with the repo's
  existing bundle script so `bundle:check` passes.
- Commit trailers: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` and
  `Claude-Session: https://claude.ai/code/session_01QT6szvUWq7mrDAA7G76mjp`.
- Shell modes: `none`, `sandbox`, `allowlist`, `unsandboxed`. `SUBHARNESS_SHELL_MODES` default
  `none,sandbox,allowlist`. `SUBHARNESS_SHELL_ALLOW` comma list of opencode shell globs.
- Plugin: `"plugins": ["opencode-sandbox"]`, unpinned. Sandbox config via `OPENCODE_SANDBOX_CONFIG_PATH`
  only (never `OPENCODE_SANDBOX_CONFIG`), `"mode": "permissive"` unless the user's override sets it.
- User override file: `~/.config/subharness/sandbox.json` (i.e. `cfg.dirs.config/sandbox.json`),
  shallow-merged per top-level key, arrays replaced.
- Private server is never unsandboxed. Shared/URL servers: no plugin, no `sandbox` mode.
- No new runtime dependencies. No em dashes in new docs text.

## Review Focus

1. Two worktree tasks started back to back: each worktree's git paths must be in the sandbox file before its
   first session opens (serialized rewrite) — Task 4 test `concurrent worktree starts both listed`.
2. `allowWrite` missing `"."` makes every project read-only (q9) — Task 3 test `allowWrite starts with dot`.
3. Linux with `bwrap` but no `socat`: status must say unavailable, not active — Task 3 test `no socat is unavailable`.
4. Resume after the user removed a mode from `SUBHARNESS_SHELL_MODES`: refused, naming the setting — Task 5 test
   `resume rechecks shell modes`.
5. Grok `isolation: "none"` must stay a reader, never an editor in `cwd` — Task 6 test `grok none stays reader`.

---

### Task 0: Spike — plugin with project config disabled; per-directory re-read (on `maintenance`)

**Files:**
- Modify: `docs/research/spikes/q9-sandbox-plugin.mjs` (maintenance worktree)
- Create: `docs/research/spikes/output/q9-sandbox-plugin-reread.txt`; append to `output/q9-findings.md`

- [ ] **Step 1:** Add mode `reread`: server env also sets `OPENCODE_DISABLE_PROJECT_CONFIG=1` and
  `OPENCODE_CONFIG_PROJECT_DISABLE=1` (as `opencode.ts` does); config via `_PATH`. Open worktree `t1` (commit
  case), then add worktree `t2`, rewrite the file to list `t2`'s git paths, open a session in `t2`, commit.
- [ ] **Step 2:** Run `node q9-sandbox-plugin.mjs reread` (needs `socat`, `bwrap`). Expected: plugin log line
  appears with the flags set; `t2` commit succeeds without restart; `t1` session still works.
- [ ] **Step 3:** If the plugin does not load with project config disabled, or `t2` fails: stop and report to the
  user before Task 3 (fallback to decide: allow `<common>/worktrees`, `objects`, `refs/heads/subharness`, `logs`
  per repo, written when the repo is first used).
- [ ] **Step 4:** Commit on `maintenance` with findings.

### Task 1: Settings

**Files:**
- Modify: `mcp/src/config.ts`, `mcp/src/configop.ts:20`
- Test: `mcp/test/config.test.ts`

**Interfaces:**
- Produces: `export type ShellMode = "none" | "sandbox" | "allowlist" | "unsandboxed";`
  `export const SHELL_MODES: readonly ShellMode[]`; on `Config`: `shellModes: ShellMode[]`, `shellAllow: string[]`,
  `legacyEditorShell: boolean` (true when `SUBHARNESS_EDITOR_SHELL` is set). `editorShell` is removed.

- [ ] **Step 1: Failing tests:** `shell modes default` (`["none","sandbox","allowlist"]`);
  `shell modes parse` (`"none, unsandboxed"` → `["none","unsandboxed"]`); `unknown shell mode throws` (message
  contains `SUBHARNESS_SHELL_MODES` and the bad value); `shell allow splits and trims`
  (`"npm test, git commit *"` → `["npm test","git commit *"]`); `legacy editor shell flagged`.
- [ ] **Step 2:** `npm test` in `mcp/` → those fail.
- [ ] **Step 3:** Implement in `loadConfig`; add `SUBHARNESS_SHELL_MODES`, `SUBHARNESS_SHELL_ALLOW` to the
  known-keys list in `configop.ts`, keep `SUBHARNESS_EDITOR_SHELL` there (reported as legacy in Task 7).
- [ ] **Step 4:** Tests pass; `tsc` errors at old `editorShell` uses are expected and fixed in Tasks 2 and 5
  (keep the build green by committing Tasks 1-2 together if needed).
- [ ] **Step 5:** Commit `feat(config): shell mode settings`.

### Task 2: Rules per shell mode; reader fixes

**Files:**
- Modify: `mcp/src/agents.ts`
- Test: `mcp/test/agents.test.ts`, `mcp/test/agents.live.test.ts`

**Interfaces:**
- Consumes: `ShellMode`.
- Produces: `editorRules(o: { shell: ShellMode; allow: string[] }): Rule[]`;
  `sessionRules(o: { shell: ShellMode; allow: string[] }): Rule[]` (replaces `isolationRules`);
  `pluginAgents(): Record<"subharness-reader" | "subharness-editor", unknown>` (no shell option: the editor agent
  denies shell; the session rules open it).

- [ ] **Step 1: Failing tests:** `none denies shell`; `sandbox and unsandboxed allow shell *`;
  `allowlist allows only listed` (allow `npm test`, deny other); `editor allows git commit` and still denies
  `git push *`, `.git/**` edits, `.opencode/**`, `opencode.json*`; `editor prompt allows commits` (system text has
  no "Never commit"); `reader allows git diff range` (`git diff HEAD~1..HEAD`, `git log --stat main...HEAD`,
  `git diff -U5 A..B`); `reader still refuses ../ args`; `reader reads .superpowers` (read allowed for
  `.superpowers/x.md`, `.github/x`), `reader denies .git and .env` (read `.git/config`, `.env.local` denied).
- [ ] **Step 2:** Run → fail.
- [ ] **Step 3:** Implement. Editor system prompt: may commit with `git add`/`git commit`; never push, rebase,
  reset or change branches; "if the brief says not to commit, don't"; without shell: "you cannot run commands or
  commit". Reader: add explicit allow rules for the git range forms placed after the dot-argument denies so they
  win (opencode last-match-wins as used elsewhere in this file); read-tool dot folders allowed, deny rules for
  `.git/**`, `.env*`, `.opencode/**` and `SECRET_FILES` kept after them.
- [ ] **Step 4:** `npm test` passes; live rule test (`agents.live.test.ts`, run as the repo already does) passes
  for the new reader git cases.
- [ ] **Step 5:** Commit `feat(agents): shell modes and SDD reader rules`.

### Task 3: `sandbox.ts` — config file, worktree git paths, status

**Files:**
- Create: `mcp/src/sandbox.ts`
- Test: `mcp/test/sandbox.test.ts`

**Interfaces:**
- Produces:
  - `sandboxFilePath(cfg: Config): string` → `<cfg.dirs.state>/sandbox.json`
  - `worktreeGitPaths(commonDir: string, worktreeId: string): string[]` → `[<common>/worktrees/<id>,
    <common>/objects, <common>/refs/heads/subharness, <common>/logs]`
  - `buildSandboxConfig(user: Record<string, unknown> | undefined, extraWrite: string[]): Record<string, unknown>`
  - `class SandboxFile { constructor(cfg: Config); add(paths: string[]): Promise<void>; remove(paths: string[]): Promise<void> }`
    (serialized by an internal promise chain; atomic write via temp + rename)
  - `type SandboxStatus = { state: "active" } | { state: "unavailable"; why: string } | { state: "not-loaded"; why: string }`
  - `sandboxStatus(o: { platform: NodeJS.Platform; which: (b: string) => string | undefined; run: (cmd: string, args: string[]) => number; serverKind: "private" | "shared" | "url" }): SandboxStatus`

- [ ] **Step 1: Failing tests:** `allowWrite starts with dot`; `user override merges shallow` (user
  `{network:{allowedDomains:["x"]}}` keeps `filesystem.allowWrite` from ours; user `mode:"enforce"` kept);
  `default mode permissive`; `worktree paths`; `add then remove`; `concurrent adds both kept` (two `add` without
  await, file lists both); `no socat is unavailable` (linux, `which("socat")` undefined → why mentions socat);
  `bwrap failing is unavailable` (run returns 1 → why mentions AppArmor/userns); `linux ok is active`;
  `darwin needs sandbox-exec`; `win32 unavailable`; `shared is not-loaded`.
- [ ] **Step 2:** Run → fail.
- [ ] **Step 3:** Implement. User override read from `<cfg.dirs.config>/sandbox.json` (missing = none;
  unparsable = throw naming the file). Our `filesystem.allowWrite` = `[".", ...user allowWrite?, ...extraWrite]`
  unless the user sets `filesystem` entirely. Bwrap probe: `bwrap --ro-bind / / --dev /dev --proc /proc -- true`.
- [ ] **Step 4:** Pass.
- [ ] **Step 5:** Commit `feat(sandbox): sandbox plugin config and status`.

### Task 4: Load the plugin in the private server

**Files:**
- Modify: `mcp/src/opencode.ts` (`start`, `PRIVATE_SETTINGS`/`mergeConfigContent`), `mcp/src/env.ts` (nothing to
  add if we set the var after `opencodeEnv`; assert it in a test), `mcp/src/worktree.ts` (export the common dir and
  id it already computes)
- Test: `mcp/test/opencode.test.ts`, `mcp/test/opencode.live.test.ts`, `mcp/test/worktree.test.ts`

**Interfaces:**
- Consumes: `SandboxFile`, `worktreeGitPaths`, `sandboxFilePath`.
- Produces: `OpencodeBackend.sandbox?: SandboxFile` (private only); `createWorktree` result gains
  `commonDir: string`.

- [ ] **Step 1: Failing tests:** `private config lists plugin` (merged content `plugins` includes
  `opencode-sandbox` and keeps a user's own plugins); `private env sets sandbox path` (equals
  `sandboxFilePath(cfg)`; `OPENCODE_SANDBOX_CONFIG` absent even if the parent env has it); `shared server untouched`;
  `concurrent worktree starts both listed` (two editor starts → file lists both worktrees' paths before either
  session is created; use fake-opencode).
- [ ] **Step 2:** Run → fail.
- [ ] **Step 3:** Implement; ops (Task 5) calls `sandbox.add(worktreeGitPaths(...))` before creating the session
  and `remove` when the worktree is removed.
- [ ] **Step 4:** Unit tests pass. Live (`opencode.live.test.ts`, skipped without `bwrap`+`socat`): editor in a
  worktree commits; `touch $HOME/<tmp>/outside` fails.
- [ ] **Step 5:** Commit `feat(opencode): load opencode-sandbox in the private server`.

### Task 5: `agent` op — role, worktree, shell; records and resume

**Files:**
- Modify: `mcp/src/ops.ts`, `mcp/src/registry.ts`, `mcp/src/server.ts:96`
- Test: `mcp/test/tools.test.ts`, `mcp/test/registry.test.ts`

**Interfaces:**
- Consumes: Tasks 1-4.
- Produces: `AgentArgs` gains `worktree?: boolean; shell?: ShellMode` (`isolation` removed; shapes pass
  `worktree`). `TaskRecord` gains `shell?: ShellMode` (replaces `editorShell`; old records with
  `editorShell: true` read as `sandbox`, false/absent as `none`). `resolveShell(requested: ShellMode | undefined,
  kind: "private" | "shared" | "url", cfg: Config): { mode: ShellMode; note?: string }`.

- [ ] **Step 1: Failing tests:** `editor needs worktree` (message names `worktree: true` and `false`);
  `reader ignores worktree and shell`; `editor in cwd` (worktree false → session in `cwd`, no worktree created,
  rules = `sessionRules`); `editor in cwd non-git allowed`; `editor cwd broad refused`; `default shell private is
  sandbox`; `default shell shared is none with note`; `sandbox on shared refused` (text: not subharness's server,
  used as configured); `unsandboxed on private refused`; `mode outside SHELL_MODES refused` (names
  `SUBHARNESS_SHELL_MODES`); `allowlist empty refused` (names `SUBHARNESS_SHELL_ALLOW`); `record stores shell`;
  `resume rechecks shell modes`; `old editorShell record maps`; `worktree removal drops sandbox paths`;
  `sandbox unavailable adds one line` (status unavailable + mode sandbox → result has the line).
- [ ] **Step 2:** Run → fail.
- [ ] **Step 3:** Implement. Editor in `cwd` still gets the outside-symlink refusal used for worktrees.
  `server.ts` calls `pluginAgents()` without options.
- [ ] **Step 4:** Pass.
- [ ] **Step 5:** Commit `feat(ops): worktree and shell parameters`.

### Task 6: Tool shapes

**Files:**
- Modify: `mcp/src/shapes/common.ts` (`mapAgentType`, `checkResume`), every shape in `mcp/src/shapes/`
- Test: `mcp/test/shapes.test.ts`

**Interfaces:**
- Produces: `mapAgentType(name: string | undefined, editing: boolean, worktree?: boolean): { subagent_type: string; worktree?: boolean }`.
  Generic shape params: `role: "reader" | "editor"` (default reader; `subagent_type` kept as alias),
  `worktree: boolean` (required for editors), `shell`. Native shapes keep `isolation: "worktree"` (→ editor,
  worktree true) and add optional `worktree` (false → editor in cwd) and `shell`.

- [ ] **Step 1: Failing tests:** `generic role editor needs worktree`; `generic role editor cwd`;
  `native isolation maps to worktree true`; `native worktree false is editor in cwd`; `grok none stays reader`;
  `shell passed through`; `resume refuses new worktree or shell`.
- [ ] **Step 2:** Run → fail.
- [ ] **Step 3:** Implement; update descriptions (one sentence each on `worktree` and `shell`, default named).
- [ ] **Step 4:** Pass.
- [ ] **Step 5:** Commit `feat(shapes): role, worktree and shell parameters`.

### Task 7: `config` report

**Files:**
- Modify: `mcp/src/configreport.ts`
- Test: `mcp/test/configreport.test.ts`

- [ ] **Step 1: Failing tests:** `report shows shell modes and allow list`; `report shows sandbox status`
  (each `SandboxStatus` variant has a line; unavailable includes the fix hint); `legacy editor shell notice`
  (names `SUBHARNESS_SHELL_MODES` and the `shell` parameter).
- [ ] **Step 2-4:** Fail, implement, pass.
- [ ] **Step 5:** Commit `feat(config): report shell modes and sandbox status`.

### Task 8: `subharness-setup` skill

**Files:**
- Create: `skills/subharness-setup/SKILL.md` (frontmatter `name`, `description` starting "Use when",
  `metadata.version: 0.1.0`)
- Modify: nothing generated by hand; run `node scripts/build.ts`

- [ ] **Step 1:** Write the checklist from the spec, each item ok/missing with the exact fix command:
  opencode on PATH or `SUBHARNESS_OPENCODE_BIN`; Node ≥ 22.18; Linux `bwrap` + `socat` (`apt install bubblewrap
  socat`, dnf/pacman equivalents), the bwrap probe, Ubuntu 24.04+ AppArmor `bwrap-userns-restrict` steps; macOS
  `sandbox-exec`; Windows: not sandboxed; npm registry reachable once; keys (`config` tool, `auth login`);
  commit signing keys under `~/.ssh`/`~/.gnupg` are hidden from the sandbox (sign outside, or turn off for agent
  commits). Never installs without the user asking.
- [ ] **Step 2:** `node scripts/build.ts`; `bash scripts/ci.sh`; `claude plugin validate .` and
  `--profile directory` pass (known CLAUDE.md warning only).
- [ ] **Step 3:** Commit `feat(skills): subharness-setup checklist`.

### Task 9: Docs

**Files:**
- Modify: `README.md`, `REFERENCE.md`, `skills/subharness/SKILL.md` (bump `metadata.version`)

- [ ] **Step 1:** README: `role`, `worktree`, `shell` and defaults, one line pointing at setup skill.
  REFERENCE: shell modes table (private vs shared/URL), settings, sandbox status, user `sandbox.json`, "Best
  effort" section (reads unconfined, shell sees provider keys, Windows unsandboxed, permissive fallback reported
  by one line, caller harness permissions out of reach, signing keys hidden, `/tmp` writable). Subharness skill:
  SDD mapping (implementer = editor, `worktree:false`, `shell: sandbox`, needs `model`; reviewer = reader).
- [ ] **Step 2:** `bash scripts/ci.sh`, validate both profiles.
- [ ] **Step 3:** Commit `docs: shell modes, sandbox and setup`.
