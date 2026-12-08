# Well-known directories and per-repo worktrees Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put subharness state and the private opencode server's folders in fixed XDG locations named `subharness`, and put editing worktrees in `repo/.subharness/worktrees/<id>`.

**Architecture:** `config.ts` computes one `Dirs` object (state root plus the four folders handed to the private server). Every caller of `privateServerDirs(join(cfg.stateDir, "opencode"))` switches to `cfg.dirs.server`. `worktree.ts` derives the worktree path from the repo's top level and adds `.subharness/` to the common git dir's `info/exclude`. A legacy-location notice in `config` replaces migration.

**Tech Stack:** TypeScript on Node ≥ 22.18 (type stripping), `node:test`, opencode 2.4.x, git.

**Spec:** `docs/superpowers/specs/2026-12-08-well-known-dirs-design.md` (on `maintenance`).

## Global Constraints

- Code lives in `mcp/src/`, tests in `mcp/test/`; erasable TypeScript only (no `enum`, `namespace`, parameter properties).
- Before each commit: `bash scripts/ci.sh`, `claude plugin validate .`, `claude plugin validate . --profile directory`. `mcp/dist/server.js` must be rebuilt (`npm run bundle` in `mcp/`, `bundle:check` passes).
- Never edit generated files by hand: change `mcp/servers.json`, then `node scripts/build.ts`.
- Never edit a repo's `.gitignore`; only `<common git dir>/info/exclude`.
- Explicit `SUBHARNESS_STATE_DIR` (not containing `${`) stays an override of the whole layout.
- Existing installs start fresh; nothing is copied automatically, credentials least of all.
- Conventional commits on a feature branch; no release in this plan.

## Review Focus

1. `XDG_*_HOME` set to relative or empty values: empty means unset (the existing `str()` helper); relative values are used as given, matching opencode.
2. Repo that is itself a linked worktree, or a submodule: the exclude goes to `--git-common-dir`, the worktree under `--show-toplevel` of the dir the task was started in.
3. Exclude file with `.subharness` (no slash) or `/.subharness/` already present, or without a trailing newline: no duplicate line; appended line starts on its own line.
4. A reader task started inside `repo/.subharness/worktrees/<id>` (adopt path): refused like the old state-dir worktrees.
5. Task started in a subfolder of the repo: worktree still goes in the repo root's `.subharness/`, not the subfolder's.

---

### Task 0: Confirm `OPENCODE_CONFIG_DIR` layers over the global config

**Files:** none committed; record the result in the spec's "Left to the builder" section on `maintenance`.

- [ ] **Step 1:** In a scratch HOME, write `~/.config/opencode/opencode.json` with `{"provider":{"a":{}},"model":"a/x"}` and `<scratch>/sh/opencode.json` with `{"model":"b/y"}`. Run `HOME=<scratch> OPENCODE_CONFIG_DIR=<scratch>/sh opencode debug config` (or `debug paths` + `debug config` if named differently in 2.4.x).
- [ ] **Step 2:** Expected: `model` is `b/y` and provider `a` is still present. If provider `a` is gone (replace, not layer), **stop and report to the user**; the rest of the plan assumes layering.
- [ ] **Step 3:** Commit the one-line finding to the spec on `maintenance`.

### Task 1: `Dirs` in config

**Files:**
- Modify: `mcp/src/config.ts` (replace `stateDir()`; add `dirs` to `Config`)
- Modify: `mcp/src/opencode.ts:120-122` (`privateServerDirs` removed or reduced to a re-export of the type)
- Test: `mcp/test/config.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface ServerDirs { XDG_DATA_HOME: string; XDG_STATE_HOME: string; XDG_CACHE_HOME: string; OPENCODE_CONFIG_DIR: string }
  export interface Dirs { state: string; server: ServerDirs }
  export function subharnessDirs(env: Env, platform: NodeJS.Platform, home: string): Dirs
  // Config gains `dirs: Dirs`; `stateDir` stays and equals `dirs.state`.
  ```

- [ ] **Step 1: Failing tests** in `config.test.ts` (`subharnessDirs`):
  - defaults, linux, home `/h`: `state` = `/h/.local/state/subharness`; server = `{XDG_DATA_HOME: "/h/.local/share/subharness", XDG_STATE_HOME: "/h/.local/state/subharness", XDG_CACHE_HOME: "/h/.cache/subharness", OPENCODE_CONFIG_DIR: "/h/.config/subharness"}`.
  - `XDG_CONFIG_HOME=/c XDG_DATA_HOME=/d XDG_STATE_HOME=/s XDG_CACHE_HOME=/k`: `/c/subharness`, `/d/subharness`, `/s/subharness` (state and server state), `/k/subharness`.
  - `SUBHARNESS_STATE_DIR=/x`: `state` `/x`; server `/x/opencode/data`, `/x/opencode/state`, `/x/opencode/cache`, config `/x/config` (the old layout, plus config).
  - `SUBHARNESS_STATE_DIR='${CLAUDE_PLUGIN_DATA}'` is ignored (defaults).
  - win32, `LOCALAPPDATA=C:\L`, `APPDATA=C:\R`: `state` `C:\L\subharness`; server data/state/cache under `C:\L\subharness\opencode\{data,state,cache}`, config `C:\R\subharness`. *(Builder's call, per spec: if Task 0's machine or opencode docs show opencode using `~/.local/share` on Windows too, match opencode instead and update this test.)*
- [ ] **Step 2:** `cd mcp && node --test test/config.test.ts` → FAIL (`subharnessDirs` not exported).
- [ ] **Step 3:** Implement `subharnessDirs`; `loadConfig` sets `dirs` and `stateDir: dirs.state`.
- [ ] **Step 4:** Tests pass.
- [ ] **Step 5:** Commit `feat(config): well-known subharness directories`.

### Task 2: Private server, `auth` and `config` use `cfg.dirs.server`

**Files:**
- Modify: `mcp/src/opencode.ts:147,221-236` (`serverStateDir` → `cfg.dirs.server`; spawn env gets all four entries; `cwd` = `cfg.dirs.state`)
- Modify: `mcp/src/authcmd.ts:33,128` (dirs from `cfg.dirs.server`; `SUBHARNESS_STATE_DIR=` prefix only when `env.SUBHARNESS_STATE_DIR` was explicitly set)
- Modify: `mcp/src/configop.ts:36,70,117` (same dirs; `privateDirs` adds `config`; the guessed config dir becomes `cfg.dirs.server.OPENCODE_CONFIG_DIR` for a private server)
- Modify: `mcp/src/configreport.ts` (report says config is `~/.config/subharness` layered over `~/.config/opencode`)
- Modify: `mcp/servers.json` → `"env": { "SUBHARNESS_LEGACY_DIR": "{data}", "SUBHARNESS_CLIENT_TYPE": "{client}" }`, then `node scripts/build.ts`
- Modify: `mcp/src/env.ts` only if `OPENCODE_CONFIG_DIR` must be dropped from the passed-through user env (it must: ours wins)
- Test: `mcp/test/opencode.test.ts`, `auth.test.ts`, `configtool.test.ts`, `configreport.test.ts`

**Interfaces:**
- Consumes: `Config.dirs` (Task 1).
- Produces: `Config.legacyDir?: string` from `SUBHARNESS_LEGACY_DIR` (ignored when it contains `${`); `ConfigFacts.privateDirs: { data, state, config }`; `ConfigFacts.legacy?: { dir: string; auth: boolean; tasks: boolean }`.

- [ ] **Step 1: Failing tests:**
  - `opencode.test.ts`: fake spawn sees `OPENCODE_CONFIG_DIR`, `XDG_DATA_HOME`, `XDG_STATE_HOME`, `XDG_CACHE_HOME` equal to `cfg.dirs.server`, even when the parent env sets `OPENCODE_CONFIG_DIR=/user`.
  - `auth.test.ts`: with default env, the printed command has no `SUBHARNESS_STATE_DIR=`; with `SUBHARNESS_STATE_DIR=/x` it has `SUBHARNESS_STATE_DIR='/x'`; `planAuth(["login"])` dirs equal `cfg.dirs.server`.
  - `configtool.test.ts`: `legacyDir` with `opencode/data/opencode/auth.json` present → `legacy.auth === true` and the report contains a copy command `cp '<legacy>/opencode/data/opencode/auth.json' '<XDG_DATA_HOME>/opencode/auth.json'` (Windows: `copy`); no file → no `legacy`. Report never prints file contents.
- [ ] **Step 2:** Run those four test files → FAIL.
- [ ] **Step 3:** Implement; delete `privateServerDirs` and fix every import (`grep -rn privateServerDirs mcp/src mcp/test` empty).
- [ ] **Step 4:** `cd mcp && npm test` passes; `node scripts/build.ts --check` passes.
- [ ] **Step 5:** Commit `feat: private server in ~/.config/subharness and XDG subharness folders`.

### Task 3: Worktrees in `repo/.subharness/worktrees`

**Files:**
- Modify: `mcp/src/worktree.ts` (`createWorktree` signature; header comment)
- Modify: `mcp/src/ops.ts:313,375` (adopt guard; call site)
- Test: `mcp/test/worktree.test.ts`, `mcp/test/tools.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export async function createWorktree(repoDir: string, taskId: string, o?: { adminDir?: ... }): Promise<Worktree>
  export async function ensureExcluded(commonGitDir: string): Promise<void>   // appends ".subharness/" to <common>/info/exclude
  export function isSubharnessWorktreePath(p: string): boolean               // a path segment pair ".subharness/worktrees"
  ```

- [ ] **Step 1: Failing tests** (`worktree.test.ts`, throwaway repos):
  - task in `repo/sub/` → worktree at `<realpath repo>/.subharness/worktrees/<id>`; `git status --porcelain` in `repo` prints nothing.
  - `<common>/info/exclude` gets exactly one `.subharness/` line after two `createWorktree` calls; a pre-existing `/.subharness/` or `.subharness` line means none is added; a file without trailing newline gets `\n.subharness/\n`; missing `info/` is created.
  - repo that is a linked worktree of another: exclude written in the main repo's common dir, worktree under the linked worktree's top level.
  - `isSubharnessWorktreePath`: true for `/r/.subharness/worktrees/w1` and `/r/.subharness/worktrees/w1/a`, false for `/r/.subharness`, `/r/x.subharness/worktrees/w1`.
  - `tools.test.ts`: adopting a session whose directory is under `repo/.subharness/worktrees/<id>` is refused with the existing "was an editing task" message; under the old `<stateDir>/worktrees` still refused.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement: path = `join(realpath(--show-toplevel), ".subharness", "worktrees", taskId)`; `ensureExcluded(common)` before `git worktree add`; adopt guard = old state-dir check OR `isSubharnessWorktreePath` on every path form.
- [ ] **Step 4:** `cd mcp && npm test` passes.
- [ ] **Step 5:** Commit `feat(worktree): worktrees in repo/.subharness/worktrees, excluded locally`.

### Task 4: Docs, bundle and full checks

**Files:** `README.md` (paths and `auth login` example), `REFERENCE.md` (directory table from the spec; `SUBHARNESS_STATE_DIR` as override; legacy notice; worktree location and exclude; host hook pattern `mcp__plugin_subharness_.*__(agent|send_message)` from the feedback), `mcp/dist/server.js`, `TODO.md` if it lists this work.

- [ ] **Step 1:** Update docs; `cd mcp && npm run bundle`.
- [ ] **Step 2:** `bash scripts/ci.sh` → all pass; `claude plugin validate .` and `--profile directory` → no errors.
- [ ] **Step 3:** Live check: `SUBHARNESS_STATE_DIR` unset, run one worktree edit task against a scratch repo with the fake or a free model; confirm `~/.local/state/subharness/tasks.json`, `~/.config/subharness/` and `repo/.subharness/worktrees/<id>` exist and `git status` in the repo is clean.
- [ ] **Step 4:** Commit `docs: well-known directories` and push the feature branch.
