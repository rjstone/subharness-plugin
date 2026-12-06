# Configuration help and key setup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a read-only `config` MCP tool (what the running server sees, providers and their status, where to edit, how to add a key) and a `subharness-mcp auth` command (keys into the private server's own credential store), plus docs and the AGENTS.md note.

**Architecture:** The backend returns a sanitized `ConfigFacts` (the only place opencode's responses are read, so secrets cannot travel further). Pure modules turn facts plus the environment into report text (`configreport.ts`) and plan an `auth` run (`authcmd.ts`). `ops.config` glues them; `registerTools` registers the tool once for every shape.

**Tech Stack:** TypeScript run by Node >= 22.18 (type stripping), `node:test`, zod, the MCP SDK; opencode 2.4.5 HTTP API.

**Spec:** `docs/superpowers/specs/2026-12-06-config-help-design.md` (this branch's `maintenance` sibling). Read it first.

## Global Constraints

- Erasable TypeScript only (no `enum`, `namespace`, parameter properties); `tsc` strict must pass.
- No em dashes in new text; the repo is public (no secrets, personal paths or account names; examples use invented provider names or Reflection's public endpoint).
- `config` is strictly read-only: no argument changes anything; no `reload`. `models` is unchanged.
- No code path reads `GET /api/credential`, runs `opencode auth export` inside the server, or reads `GET /api/provider` `settings` beyond a boolean "an `apiKey` is set". Never output a variable's value, length or prefix.
- `config` names every filtered variable only if some provider expects that exact name; never the excluded prefixes (`CLAUDE*`, `CCR_*`, `MCP_*`, `SUBHARNESS_*`).
- Work on branch `feat/config-help` in a worktree of `main` (`git worktree add -b feat/config-help ../sh-config origin/main`); one PR; the user merges. Before the push: `bash scripts/ci.sh && node mcp/scripts/bundle.mjs --check && claude plugin validate . && claude plugin validate . --profile directory`.
- Commit messages are conventional (`feat(mcp): ...`, `docs: ...`).

## Observed opencode 2.4.5 responses (the test fake is older; do not copy its shapes)

- `GET /api/info` returns top-level `{version, pid, ...}` (the fake wraps it in `data`): read `j.data?.version ?? j.version`.
- `GET /api/config` returns a bare array `[{type: "directory", path}]` (global config folder first).
- `GET /api/provider?location[directory]=<dir>` returns `{location, data: [{id, integrationID?, name, activation: "enabled"|"auto", package, settings: {apiKey?, baseURL?}, headers?}]}`: only providers in play. **`settings.apiKey` can be a real key.**
- `GET /api/integration?location[directory]=<dir>` returns `{location, data: [{id, name, methods: [{type: "key", label?} | {type: "env", names: string[]}], connections: [{type: "env", name} | {type: "credential", id, label, method}]}]}`: 338 entries.
- A provider's integration id is `integrationID ?? id`. A custom provider with no env names and no `apiKey` has `connections: []` and only a `key` method.
- opencode does not read `.env` files; config edits show up in a running server at once.

## Review Focus

- `SUBHARNESS_SERVER=http://user:pass@host:1` must show as `http://host:1` in the settings section (Task 4).
- A sentinel in `/api/provider` `settings.apiKey`, in a credential's `key`, and in a filtered environment variable must never appear in any output (Tasks 1 and 4).
- opencode missing or unreachable: `config` still returns the paths, settings and environment sections plus one line saying why the rest is missing, and is not an error result (Task 4).
- `provider: "a"` (matches most of the 338) must not dump them all: at most 50 lines and "N more, add words" (Task 4).
- `auth import` with names that don't exist, an export that fails, an unknown subcommand, `auth export`, no opencode binary: nonzero exit, nothing partial reported as success (Task 3).

---

### Task 1: Backend facts (sanitized) from opencode

**Files:**
- Modify: `mcp/src/backend.ts`, `mcp/src/opencode.ts`, `mcp/test/fake-backend.ts`
- Test: `mcp/test/opencode.test.ts` (follow its existing `startFake` + `OpencodeBackend` pattern for `models`)

**Interfaces:**
- Produces (in `backend.ts`):
  ```ts
  export type Connection = { type: "env"; name: string } | { type: "credential"; method: string };
  export interface ProviderInfo { id: string; name: string; integrationId: string; activation: string; apiKeySet: boolean }
  export interface IntegrationInfo { id: string; name: string; envNames: string[]; offersKey: boolean; connections: Connection[] }
  export interface ConfigFacts { version?: string; providers: ProviderInfo[]; integrations: IntegrationInfo[]; configDirs: string[] }
  // Backend gains:
  configFacts(cwd?: string): Promise<ConfigFacts>;
  ```
- Produces: `FakeBackend.facts: ConfigFacts` (default: one provider `openrouter` connected by env, two integrations) and `configFacts()` returning it, or throwing `startError` like `models` does.

- [ ] **Step 1: Write the failing tests** in `opencode.test.ts`: `configFacts maps providers, integrations and config dirs`, using fake routes for `/api/info` (top-level version), `/api/config`, `/api/provider`, `/api/integration` shaped as in "Observed responses"; assert `providers[0]` has `apiKeySet: true` and `integrationId`, `integrations[0].envNames`, `offersKey`, a credential connection mapped to `{type: "credential", method: "key"}` (no id, no label), `configDirs` equals the bare array's paths, `version` read from the top level.
- [ ] **Step 2: Write the sentinel test** `configFacts never carries a secret`: the fake serves `settings.apiKey: "SENTINEL-1"`, a credential entry whose `value.key` is `"SENTINEL-2"` at `/api/credential`, and a connection label `"SENTINEL-3"`; assert `JSON.stringify(facts)` contains none of them and that the fake's request log has no `/api/credential` request.
- [ ] **Step 3: Run** `cd mcp && node --test test/opencode.test.ts` and see both fail.
- [ ] **Step 4: Implement `OpencodeBackend.configFacts(cwd = process.cwd())`** using `ensureLocation`, `this.api` and `this.loc(cwd)`; map each response field by field into the types above (never spread a raw object); `/api/config` and `/api/info` failures give `configDirs: []` and no `version` rather than throwing. Add the interface method and the `FakeBackend` field and method.
- [ ] **Step 5: Run** `cd mcp && node --test test/opencode.test.ts && npm run typecheck`; expect PASS.
- [ ] **Step 6: Commit** `feat(mcp): sanitized provider and config facts from opencode`.

### Task 2: Environment near-miss scan

**Files:**
- Modify: `mcp/src/env.ts`
- Test: `mcp/test/env.test.ts`

**Interfaces:**
- Produces: `export function filteredKeyNames(parent: Record<string, string | undefined>, cfg: { passEnv: string[] }, expected: Iterable<string>): string[]`: names (original spelling, sorted) of variables in `parent` that `opencodeEnv` would not pass, whose upper-case name is in `expected` (compared upper-case), and that do not start with an `EXCLUDED` prefix. Returns names only.

- [ ] **Step 1: Write the failing test** `filteredKeyNames reports only unpassed names a provider expects`: parent has `CORP_KEY`, `OPENROUTER_API_KEY`, `GITHUB_TOKEN`, `CLAUDE_CODE_TOKEN`, `SUBHARNESS_X_API_KEY` (values are sentinels); expected has `CORP_KEY`, `OPENROUTER_API_KEY`, `CLAUDE_CODE_TOKEN`, `SUBHARNESS_X_API_KEY`; assert the result is exactly `["CORP_KEY"]`; with `passEnv: ["CORP_KEY"]` it is `[]`; the output contains no sentinel.
- [ ] **Step 2: Run** `cd mcp && node --test test/env.test.ts`; expect FAIL (not exported).
- [ ] **Step 3: Implement** `filteredKeyNames` in `env.ts` by reusing `opencodeEnv`, `allowed` and `EXCLUDED` (no duplicated rules).
- [ ] **Step 4: Run** the same command and `npm run typecheck`; expect PASS.
- [ ] **Step 5: Commit** `feat(mcp): scan for key variables the env filter drops`.

### Task 3: `subharness-mcp auth`

**Files:**
- Create: `mcp/src/authcmd.ts`
- Modify: `mcp/src/opencode.ts` (extract the private folders), `mcp/src/server.ts` (`main` dispatch)
- Test: `mcp/test/auth.test.ts`

**Interfaces:**
- Produces (`opencode.ts`): `export function privateServerDirs(stateDir: string): { XDG_DATA_HOME: string; XDG_STATE_HOME: string; XDG_CACHE_HOME: string }` (`<stateDir>/opencode/{data,state,cache}`); `startPrivate` uses it.
- Produces (`authcmd.ts`):
  ```ts
  export type AuthPlan =
    | { kind: "run"; args: string[]; dirs: Record<string, string> }            // login | logout | list
    | { kind: "import"; names: string[] | "all"; dirs: Record<string, string> }
    | { kind: "refuse"; message: string };                                      // exit code 2
  export function planAuth(argv: string[], env: NodeJS.ProcessEnv): AuthPlan;
  export function runAuth(argv: string[], env: NodeJS.ProcessEnv): Promise<number>; // exit code
  export function authHint(o: { cfg: Config; argv1: string; platform?: NodeJS.Platform }): string; // the printed command
  ```
- Consumes: `loadConfig`, `findExecutable` (`process.ts`), `privateServerDirs`.

- [ ] **Step 1: Write the failing `planAuth` tests**: `login`, `logout`, `list` give `args: ["auth", sub, "--standalone", ...rest]` and `dirs` equal to `privateServerDirs(cfg.stateDir)` (state dir from `SUBHARNESS_STATE_DIR`, else the default); `import` with names gives those names, with `--all` gives `"all"`, with neither gives a refusal that mentions `--all`; `export`, an unknown word and no word refuse with a usage text; with `SUBHARNESS_SERVER=shared` or an http URL every plan refuses and the message mentions `opencode auth login`.
- [ ] **Step 2: Write the failing `runAuth` tests** with a fake `opencode` (a small node script in a temp dir named by `SUBHARNESS_OPENCODE_BIN`) that records its argv and `XDG_DATA_HOME`: `list` is run with the private `XDG_DATA_HOME`; `import openrouter` runs `auth export openrouter` with the **caller's** environment (no XDG override) and `auth import --standalone` with the private one, and the fake's import side receives the export's stdout (a sentinel JSON) while `runAuth`'s own captured output never contains the sentinel; exit codes: import's, else export's when nonzero; a missing binary returns 127 with the same hint as the server (`set SUBHARNESS_OPENCODE_BIN ...`).
- [ ] **Step 3: Write the failing `authHint` tests**: default state dir gives `npx -y subharness-mcp auth login` when `argv1` contains `/_npx/` or `node_modules/subharness-mcp`, else `node <argv1> auth login`; a non-default `cfg.stateDir` prefixes `SUBHARNESS_STATE_DIR='<dir>' ` (POSIX) or `set "SUBHARNESS_STATE_DIR=<dir>" && ` (win32).
- [ ] **Step 4: Run** `cd mcp && node --test test/auth.test.ts`; expect FAIL.
- [ ] **Step 5: Implement** the three functions. `runAuth` for `import`: spawn export with `stdio: ["ignore", "pipe", "inherit"]`, then spawn import with `stdio: [exportChild.stdout, "inherit", "inherit"]` so the bytes move between the processes without passing through our code; for `run`, `stdio: "inherit"`. Do not print anything but a one-line "no restart needed" after a successful `login` or `import`.
- [ ] **Step 6: Wire `main()`** in `server.ts`: if `process.argv[2] === "auth"`, `process.exit(await runAuth(process.argv.slice(3), process.env))` before anything else starts. Add a test that `node src/server.ts auth export` exits 2 and prints usage.
- [ ] **Step 7: Live check against the real opencode in this sandbox** (throwaway `SUBHARNESS_STATE_DIR`, dummy keys only): `auth import` between two state dirs (as in the spec's verified facts) and `auth list`. Then try `auth login` under a pseudo-terminal (for example `script -qec '<cmd>' /dev/null`) and check `auth list` shows the credential in the private folder. If `login` demonstrably fails, remove it from `planAuth`, the hint and the docs; if it can only not be exercised (needs a browser or a human), keep it and let Task 5 say it is passed straight to opencode and untested here.
- [ ] **Step 8: Run** `cd mcp && node --test test/auth.test.ts && npm run typecheck`; expect PASS.
- [ ] **Step 9: Commit** `feat(mcp): subharness-mcp auth command`.

### Task 4: The `config` tool

**Files:**
- Create: `mcp/src/configreport.ts`
- Modify: `mcp/src/ops.ts` (`Ops.config`, `ToolDeps.env?`/`argv1?`), `mcp/src/shapes/common.ts` (`registerConfig`), `mcp/src/tools.ts`, `mcp/src/server.ts` (pass `env`), `mcp/test/shapes.test.ts` (tool lists)
- Test: `mcp/test/configreport.test.ts`, `mcp/test/configtool.test.ts` (use `setup` as in `tools.test.ts`)

**Interfaces:**
- Consumes: `Backend.configFacts`, `filteredKeyNames`, `authHint`, `loadConfig`.
- Produces (`configreport.ts`):
  ```ts
  export function providerStatus(p: ProviderInfo, i: IntegrationInfo | undefined): string;
  export function catalogueLines(integrations: IntegrationInfo[], words: string[], cap?: number): string[]; // default cap 50
  export function redactUrl(raw: string): string;                       // drops user:pass@
  export function configFilePath(configDir: string | undefined, existing: (p: string) => boolean): { path: string; note?: string };
  export function parseDebugPaths(text: string): string | undefined;   // the `config` line of `opencode debug paths`
  export function formatReport(i: ReportInput): string;                // ReportInput is defined here; fields = the sections of spec section 1
  ```
- Produces: `Ops.config(a: { provider?: string; all?: boolean }): Promise<OpResult>`; tool `config` in every shape, registered last; description states it is read-only.

- [ ] **Step 1: Write the failing `configreport` tests**: `providerStatus` returns exactly `connected via env OPENROUTER_API_KEY`, `connected via saved credential`, `key set in the config file`, `not connected: expects MYPROV_API_KEY`, `no key to check (may still work)` for the five cases (precedence in that order: connection, then `apiKeySet`, then env names, then none); `catalogueLines` matches words against id and name, shows env names and whether a key login is offered, caps at 50 with a "N more" line; `redactUrl("http://u:p@h:1/x")` is `http://h:1/x`; `configFilePath` picks `opencode.json`, notes an existing `opencode.jsonc`; `parseDebugPaths` reads the `config` line of the real output format (`config       /root/.config/opencode`).
- [ ] **Step 2: Write the failing `configtool` tests** through the MCP client: default call lists in-play providers with their statuses and one "N other known providers; ask with provider" line and none of the catalogue; `provider: "groq"` returns matching catalogue lines or "No provider matches"; `all: true` lists the catalogue; a filtered `CORP_KEY` (value `SENTINEL-4`) that a catalogue entry expects shows the name and `SUBHARNESS_PASS_ENV` and not the value; `SUBHARNESS_SERVER` URL with `user:pass@` shows redacted; private mode prints the file to edit, the private data folder and the `auth` command (with the `SUBHARNESS_STATE_DIR` prefix when non-default); `shared` mode prints no `auth` line and mentions `opencode auth login`; `FakeBackend` throwing `BackendUnavailable` still returns the settings, paths and environment sections with one line giving the reason, not an error result; an unknown argument is an error (existing strict wrapper); `models` output is unchanged.
- [ ] **Step 3: Update `shapes.test.ts`**: append `"config"` to every shape's expected tool list (ten places); run and see them fail along with the new tests.
- [ ] **Step 4: Implement `configreport.ts`** (pure; no I/O except the injected `existing`).
- [ ] **Step 5: Implement `ops.config`** in `ops.ts`: settings = `SUBHARNESS_*` variables present in `deps.env` (default `process.env`), values redacted with `redactUrl` where they parse as URLs, `SUBHARNESS_PASS_ENV` shown as names only; config dir = `facts.configDirs[0]`, else `opencode debug paths` run with the private server's environment (`opencodeEnv` plus the private `XDG_*`), else the guess `$XDG_CONFIG_HOME/opencode` or `~/.config/opencode` flagged "(a guess)"; near-miss names = `filteredKeyNames(env, cfg, every envName of every integration)`; model counts per provider from `backend.models()`. Catch `BackendUnavailable` around the facts call.
- [ ] **Step 6: Implement `registerConfig(server, ops)`** in `common.ts` (inputSchema `{ provider: z.string().optional(), all: z.boolean().optional() }`, description includes "Read-only" and the roughly 4,000-token cost of `all`) and call it in `registerTools` (`tools.ts`) right after `s.register(...)`, inside the existing `try`, so the strict-input wrapper applies. Pass `env` and `argv1: process.argv[1]` through `ToolDeps` from `createServer`.
- [ ] **Step 7: Run** `cd mcp && npm test && npm run typecheck`; expect PASS.
- [ ] **Step 8: Live check** with the real opencode in this sandbox (throwaway state dir, dummy keys, one custom provider with a placeholder `apiKey`): call the tool through a real `createServer` and read the output once; confirm `configDirs[0]` is the global folder, the model list shows a provider added to the config file after the server started, and no dummy key appears. Fix the facts mapping if the real shapes differ.
- [ ] **Step 9: Commit** `feat(mcp): read-only config tool`.

### Task 5: Documentation, skill, TODO and AGENTS.md

**Files:**
- Modify: `README.md`, `REFERENCE.md`, `skills/subharness/SKILL.md`, `TODO.md`, `AGENTS.md`

- [ ] **Step 1: README "Keys and providers"**: three short recipes with copy-paste examples: a provider opencode knows (key as an environment variable), a custom OpenAI-compatible provider (config snippet at the file `config` names; `env` for a real key, placeholder `apiKey` only for proxy-injected or keyless; Reflection's public endpoint as the example), and `auth login` / `auth import` with the exact commands; a "not working? ask your agent to call `config`" line. Keep the README short; move detail to REFERENCE.md.
- [ ] **Step 2: REFERENCE.md**: the `config` tool (arguments, sections, statuses, the near-miss rule), the `auth` command (subcommands, `import` needs names or `--all`, it is a copy, shared/URL refusal, `login`'s tested status from Task 3 step 7), a table of the config layers and private folders, and a note that `models` lists providers with no key.
- [ ] **Step 3: Skill**: add "Helping configure a provider" (call `config` first; never ask for a key in chat; edit the config file with your file tools and, if refused, give the user the path and snippet; keys via the terminal command `config` prints; confirm with `models` and one small read-only run); bump `metadata.version` to `0.3.0`.
- [ ] **Step 4: TODO.md**: remove the three items (#12 to #14) and the "opt-in way to use keys saved with `opencode auth`" item; add "auto-sync of opencode credentials", "a separate `reload` tool (not an argument of `config`), only if an edit does not show up live" and, if Task 3 step 7 left it, "live-test `auth login` with a person".
- [ ] **Step 5: AGENTS.md (plugin part)**: one sentence in the npm facts list: `server.json`'s `description` is capped at 100 characters by the MCP Registry schema.
- [ ] **Step 6: Run** `claude plugin validate . && claude plugin validate . --profile directory` and `node scripts/build.ts --check`; expect pass (the skill version bump may need `node scripts/build.ts` for `skills/index.json`).
- [ ] **Step 7: Commit** `docs: configuration help, key setup and the server.json note`.

### Task 6: Bundle, gates, branch and PR

- [ ] **Step 1:** `node mcp/scripts/bundle.mjs` (rebuilds `mcp/dist/server.js`), commit `build: rebuild the bundle`.
- [ ] **Step 2:** run the full gate from "Global Constraints"; expect all green.
- [ ] **Step 3:** `git config --add remote.origin.fetch '+refs/heads/feat/config-help:refs/remotes/origin/feat/config-help'`, `git push -u origin feat/config-help`.
- [ ] **Step 4:** open the PR with `gh api repos/rjstone/subharness-plugin/pulls -f title='feat: config tool and auth command' -f head=feat/config-help -f base=main -F body=@<file>` (body: summary, the spec link, the live-check results, the unverified items); subscribe to its activity; never approve or merge.

After the user merges: a minor release when asked (`gh api -X POST repos/rjstone/subharness-plugin/actions/workflows/release.yml/dispatches -f ref=main -f 'inputs[version]=X.Y.Z'`; ask for the number), then watch release, `start-npm-publish`, `npm-publish` (the first OIDC test; staged approval by the user), then `mcp-registry` by hand.
