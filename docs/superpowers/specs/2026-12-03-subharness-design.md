# subharness: design

Date: 2026-12-03. Status: draft for review.

## Intent

subharness is one plugin, built from `rjstone/harness-plugin-template`, that lets any coding
harness hand tasks to subagents running in a **sub-harness** on any model. The plugin ships a
local MCP server plus skills (and later agents and commands). The MCP tools feel like the
host's own subagent tool (`Agent` in Claude Code, Kimi and Qwen; `task` in opencode and Kilo).

Why it exists:

1. Many hosts can't run subagents on third-party models. Claude Code subagents can change
   model but not provider; Pi has no subagents; Gemini CLI subagents are Gemini-only; Cline's
   `spawn_agent` takes no model. Copilot, VS Code, Cursor, Amp and Antigravity probably have the
   same gap (unconfirmed). Qwen Code, Kilo Code and opencode already do this natively.
2. opencode's free models are only usable inside the opencode harness. subharness gives any
   host access to them.

A model on its own can't be a subagent: something must run the tool loop. So the plugin
delegates to a sub-harness, and the sub-harness talks to providers. The first and only v1
sub-harness is **opencode v2**, driven as a server through its SDK. It is open source, has a
server mode with a client SDK, and reaches every provider its config knows (opencode Go and
Zen, cline-pass, OpenRouter, NIM, local models). The design keeps a backend seam so other
sub-harnesses can be added, but adds none in v1.

## Goals

- Start a subagent from any supported host with one tool call: prompt, optional model and agent
  type, foreground or background.
- Background runs with explicit wait, follow-up (resume) and stop, because only some hosts
  deliver completion notices to the model.
- Read-only by default; editing opt-in, isolated in a git worktree.
- Any model opencode lists, including free ones, chosen per call or by default.
- Installs into every harness the template supports, from one repo, eventually. v1 targets
  **Claude Code only** (the user, 2026-12-03): every other harness is switched off in
  `plugin.config.json` until it has been tested. The order in which to turn them on comes from
  the harness research (see "Later").

v1 is done when the plugin, installed in Claude Code, can start read-only and worktree
subagents on an opencode model (including a free one), run them in the foreground and the
background, resume, wait for and stop them, and the checks in `scripts/ci.sh` pass.

## Non-goals (v1)

- Plain completion calls without a sub-harness (no tool loop). The `decisions` skill in
  `rjstone/agent-skills` covers that kind of call.
- Editing the host's working tree directly (deferred, see "Later").
- Translating host agent definitions (`.claude/agents/*.md` etc.) into subagent types
  (deferred; Claude Code first).
- Sub-harnesses other than opencode.
- Policy about *how* to delegate (e.g. "never run tests", "main thread may not call it").
  Such rules are opinions; they belong in optional skills or agents, not in the server.

## Anti-goals

- A subagent ending up with more power than its parent harness gave the user (writes outside
  the worktree, shell access in read-only mode).
- Interfering with the user's own opencode sessions or state.
- A plugin that only works where Bun, Python or git are installed. Node is the one runtime
  requirement (plus opencode itself).
- Secrets in the repo or in tool output. Provider keys stay in opencode's own auth store or
  environment.

## Constraints

- Template rules apply (`AGENTS.md`): generated manifests from `plugin.config.json`, the MCP
  server listed once in `mcp/servers.json`, name rule, conventional commits, release flow.
- opencode v2 only (the installed CLI is 2.4.x; v1 flags such as `--pure` are gone). The
  server API is partly marked experimental, so the backend must isolate it.
- MCP tool calls may be cut off by the host after a timeout; long work must be able to move to
  the background and be collected with `wait`.
- MCP progress and push notifications can't be relied on across hosts.

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | TypeScript on Node with the MCP SDK and `@opencode/sdk`, bundled into one dependency-free file, published to npm with a `bin` entry, started with pinned `npx`. | Fits the template's Node 22.18+ TypeScript tooling; typed opencode API; opencode-delegate's parts port easily. Needs a bundle step, an npm package and a publish job. |
| B | Python standard library, MCP protocol and opencode HTTP API by hand. | No build or dependencies, but hand-written MCP, SSE and untyped experimental endpoints. |
| C | TypeScript run from source by Node type stripping. | No build, but plugin caches have no `node_modules`, so dependencies would install on the user's machine. |

Dropped: Bun (extra runtime), shelling out to `opencode run` (the user chose server + SDK).
The user picked A, with `npx` as the default launch and the bundled local file as a config
option.

## Decisions

### Architecture

```
host harness ──MCP stdio──▶ subharness MCP server (Node) ──SDK/HTTP──▶ opencode serve
                                   │                                     (private by default)
                                   └─ task registry, guards, worktrees
```

- The MCP server owns a **task registry**: one task = one opencode session plus local state
  (status, worktree, counters). The task id is the opencode session id, so a task can be
  resumed after the MCP server restarts.
- A `Backend` interface (start/stop server, create session, prompt, wait/events, interrupt,
  list models, list agents) has one implementation, `opencode`. [Builder: the exact shape.]

### Project directory [writer's call]

The project directory is taken from, in order: the `cwd` argument; the MCP `roots` the host
offers (first root); the MCP server process's working directory. If none is usable, `agent`
fails with a message asking for `cwd`. Editing additionally needs that directory to be inside
a git work tree.

### Task lifecycle [writer's call]

- The registry is persisted as a small JSON file in the state directory, so `list`, `wait`
  and `send_message` work across MCP server restarts. `wait`/`send_message` also accept an
  opencode session id the registry has never seen (adopting it).
- When the MCP server exits, the private opencode server stops and running tasks are marked
  `interrupted`; `send_message` resumes one (starting the private server again on demand).
- Finished results are kept until `stop` or until they are 7 days old. Worktrees are never
  deleted automatically; `list` shows them with their path so the host or user can remove
  them.
- Concurrency limit default 4. Calls beyond it are queued (status `queued`), not rejected.
- Provider errors such as HTTP 429 fail the task with the provider's message; no automatic
  model fallback (choosing a model is the caller's job).
- A foreground call promoted to the background returns the task id and a line saying it moved
  to the background and to collect it with `wait`.

### Server mode (configurable)

- `private` (default): the MCP server starts its own `opencode serve` on a free local port,
  in its own process group, and stops it when the MCP server exits. It uses **its own state
  directories** (data, logs, sessions database), pointed there with environment variables,
  so two private servers, and the user's own opencode, never write the same files. It uses
  the user's central opencode **config and auth**, so all providers and free models are
  available; where that config would override something subharness needs (permissions of its
  own agents, for example), subharness's settings win.
- `shared`: attach to opencode's shared background service.
- `<url>`: an opencode server elsewhere (another machine, a container).

Open, to be found by a spike: which environment variables move opencode v2's state but not its
config and auth, and whether two servers conflict without them.

[Writer's call] The user's config is loaded as is (providers, auth, agents, MCP servers,
plugins). subharness's own agents use `subharness-` prefixed names so they can't collide with
the user's, and their permission rules are injected per agent, so the user's global
permissions can't loosen them.

### Tools

Names and parameters mirror the existing `Agent`/`task` tools, so models already know them.
The host shows them prefixed with the server name (e.g. `mcp__subharness__agent`). [Names are
the writer's call; the user asked for an Agent-tool-like interface.]

| Tool | Parameters | Returns |
|---|---|---|
| `agent` | `prompt` (required), `description` (3-5 words), `subagent_type` (opencode agent or plugin agent; default: the plugin's read-only agent), `model` (`provider/model[#variant]` or a loose name), `run_in_background` (default false), `isolation: "worktree"` (required for editing), `cwd` (default: the project directory), `max_turns` | foreground: the final report plus task id and summary counters; background: the task id at once |
| `send_message` | `task_id`, `message`, `run_in_background` | resumes the task with its history (and worktree); same returns as `agent` |
| `wait` | `task_id` (or a list), `timeout_seconds` (capped below typical host MCP timeouts) | the result if finished, else the current status, so the caller can wait again |
| `stop` | `task_id` | interrupts the session; returns what it produced so far |
| `list` | none | this server's tasks with status, plus available agent types |
| `models` | optional filter | models opencode can use, with free ones marked |

A foreground `agent` call that runs longer than a threshold moves itself to the background and
returns the task id, so a host timeout never loses work. Host MCP timeouts range from 60 s
(Kimi, Cline, Junie) to 30 min idle (Claude Code), so the threshold is configurable, with a
default of about 45 s for unknown hosts and a longer one where the host is known to keep calls
alive. While a foreground call runs, the server sends MCP progress notifications (Claude Code,
Copilot, Gemini and Kilo use them to keep the call alive). See
`docs/research/2026-12-03-harness-subagents.md`.

### Permissions

- **Read-only (default):** the subagent runs a plugin-supplied opencode agent whose opencode
  permissions deny edits and writes, and allow the shell only for an **allowlist** of
  read-only commands (e.g. `grep`, `rg`, `ls`, `cat`, `head`, `find`, `git log/diff/show/status`);
  every other command is denied (the user, 2026-12-03). Enforcement is by opencode, not by
  prompt text. A test confirms that a denied command (e.g. a write via the shell) is actually
  blocked. The exact list is the builder's call; when in doubt, leave a command out.
- **Editing (opt-in):** only with `isolation: "worktree"`. The server creates a git worktree
  from the project's current HEAD, runs a plugin-supplied editing agent there, and keeps the
  worktree for the host to review, merge or discard. The result reports the worktree path,
  branch and changed files. Not a git repo: editing is refused.
- Nothing in v1 edits the host's working tree directly.

### Agent types

v1 offers opencode's own agents (`general`, `explore`, `plan`, `build`, plus the user's) and the
plugin's own agents. The plugin's agents are shipped as opencode agent config (prompt,
permissions) that subharness passes to its opencode server. Translating host agent files is
"Later".

### Robustness (parts and ideas from opencode-delegate)

Port or adapt from `aashahin/claude-opencode-delegate` (MIT) and its fork
`PacAnimal/opencode-subagent-for-claude` (MIT), credited in the README:

- idle timeout and optional hard timeout;
- loop guard (repeated context compactions without edits) and stall guard (many steps without
  edits in editing mode), each answered by a nudge that resumes the session, up to a budget;
- read budget for read-only runs (told to answer once it has read enough);
- low CPU and I/O priority for the private server, on by default;
- cleanup of the whole process group when a run or the server stops;
- loose model-name resolution (`kimi k3`, `opus 5.5`) and a preferred-provider order;
- a cap on returned text.

### Configuration

Environment variables (set by the user in the host's MCP env or shell), prefix `SUBHARNESS_`:
server mode (`private`/`shared`/URL), opencode binary path, default model, default read-only
model, timeouts, guard thresholds, maximum concurrent tasks, low priority on/off, launch mode
(`npx` or local bundle; see Packaging). Exact names are the builder's call. A config file can
come later if env vars prove too limited.

The state directory for the private server comes from the harness's plugin data variable
(`{data}` in `mcp/servers.json`) where it exists. Gemini has none, so the server falls back to
a per-user state folder (XDG state dir on Linux and macOS, `%LOCALAPPDATA%` on Windows).
[Note: the template errors on `{data}` while `gemini` is on, so the fallback must be done in
code, not in `servers.json`.]

### Packaging and release

**v0.1 launches the local bundle** (`node {root}/mcp/dist/server.js`) (the user,
2026-12-03): there is no npm account yet and the package name isn't final (`subharness-mcp`
is the favourite if it is free). Switching the default to `npx` is a later step, once the
package is published. Everything below about npm describes that target state; the builder
should keep the package layout ready for it but not build the publish job in v0.1.

- Server source in `mcp/`, with its own `package.json` (name `subharness-mcp`, or a scoped
  name if taken), a `bin` entry with a Node shebang, bundled to `mcp/dist/server.js` with all
  dependencies inside. The bundle is committed so the local launch works from a plugin cache.
- `mcp/servers.json` launches `npx -y subharness-mcp@<version>`, with the version pinned to the
  plugin version. The generator (or a `{version}` placeholder added to the template) keeps it in
  step; `mcp/package.json`'s version follows `plugin.config.json` too.
- The local alternative is `node {root}/mcp/dist/server.js`, selected by config. [How a
  user selects it across harnesses is the builder's call: e.g. a second server entry disabled by
  default, or a documented manual edit.]
- The release workflow publishes the npm package after tagging, with npm trusted publishing
  (OIDC), no stored token. CI fails if the bundle is stale.
- Template changes this needs (a `{version}` placeholder, an npm publish step) go into
  `harness-plugin-template` or `plugin-marketplace` first, per the template's drift rule.

### Skills (v1)

One skill, e.g. `subharness`: when to delegate, how to brief (self-contained prompt), choosing
models (free/cheap for grunt work), read-only vs worktree, collecting results with `wait`,
reviewing a worktree. Plain and harness-neutral.

## Spikes before or early in the build

1. opencode v2 prompt body: how to set provider/model, variant and agent per prompt (the docs
   didn't render it).
2. State isolation: the environment variables for a private server's state, and whether two
   servers conflict without them.
3. Plugin-supplied agents: the best way to give the private server extra agents and
   permissions (config content env var, a config dir, or the API) without changing the
   user's files.
4. One server, many directories: confirm sessions in different `cwd`s run concurrently.
5. Events: confirm the event stream reports steps, edits and compactions well enough for the
   guards.

[Writer's call] Spikes come first in the plan. On a negative result the feature degrades
rather than blocking v1: `max_turns` is enforced by the server counting steps and
interrupting; a guard the events can't support is left out and noted in the README; if
per-prompt model or agent selection is missing, the server sets them on the session before
prompting.

## Later

- Edit the host's working tree directly, with a guarantee that subagent permissions never
  exceed the parent harness's.
- Host agent definitions as `subagent_type`, starting with Claude Code (likely: drop metadata
  that doesn't apply, map `model` and `tools`).
- Other sub-harnesses behind the `Backend` interface.
- Per-harness agents and commands (a Claude Code agent or command wrapping the tools).
- Turn on other harnesses in this order, each after a real install test (from
  `docs/research/2026-12-03-harness-subagents.md`): Gemini CLI; Cursor and Antigravity; Codex
  and Copilot CLI / VS Code; Kiro, Augment, Devin, Cline, Amp; Pi (needs a Pi extension, not
  MCP); natively capable harnesses last. Roo Code is shut down and is skipped.
- Re-check the research rows marked [U] when enabling each harness.

## Left to the builder

Internal module layout, the `Backend` interface's exact shape, env var names, the foreground
timeout threshold, guard defaults (opencode-delegate's are a starting point), test strategy
(a fake opencode server for unit tests; one real smoke test), and the skill's wording.

## Changes during the build (2026-12-03)

Rulings made while building v0.1 (the build ledger has the reasons). They amend the text above.

- **Keys.** opencode keeps keys saved with `opencode auth` in its database under the data
  folder, which the private server moves. So the private server does not see them; v0.1 relies on
  provider keys in environment variables or config `{env:...}`, and on opencode's own models (no
  key). Copying the user's database would copy their secrets and history. This replaces "uses the
  user's central opencode config and auth".
- **State.** The private server's data, state and cache folders are stable
  (`<stateDir>/opencode/...`, no process id), so tasks resume after a restart. Private servers that
  share one state folder share one opencode database (spiked: no lock errors). This replaces
  "never write the same files".
- **Several windows, one task list** (final review). Every Claude Code window runs its own MCP
  server on the same `tasks.json`. Each record names its owner process; every write merges with
  the file under an `O_EXCL` lock file (a lock older than 5 s is taken as left by a crashed
  writer); startup marks interrupted (and `.git`-checks) only tasks whose owner is gone;
  `send_message` and `stop` refuse a task another live server owns. Malformed records are dropped
  at load.
- **Shared and URL modes** can't inject the plugin's agents, so `subharness-reader` and
  `subharness-editor` are refused there unless the user's opencode config defines them; read-only
  is never silently dropped.
- **Read-only shell.** Permission patterns match the raw command text, so the allowlist shrank to
  `ls`, `cat`, `head`, `wc`, `pwd`, `git status/log/diff/show` (no `find`, `rg`, `grep` or `tail`
  in the shell; opencode's glob, grep and read tools cover them). After the allows, commands with
  quotes, `\`, `$`, `=`, `~`, braces, brackets, redirects, pipes, chaining or tabs are denied, and
  git options that write files, run programs or read outside the repo are denied by prefix. The
  reader also has no web, `execute` or sub-subagents. Rules use only allow and deny, never `ask`.
- **Allowlist first** (final review). opencode's default is `* * allow`, so any tool not denied
  (MCP tools from the user's config, custom and plugin tools, `question`) was available. Every
  plugin agent's rules now start with `deny *` and allow back only `read`, `glob`, `grep`,
  `skill`, the reader's shell allowlist, and `edit`/`write` (and the shell with
  `SUBHARNESS_EDITOR_SHELL`) for the editor; specific denies follow. Cost: a new opencode tool is
  unavailable until it is allowlisted.
- **Reader confined to the project** (final review). `external_directory` is never allowed back
  for the reader, `.env` files (every case spelling, any folder) are denied to the read and grep
  tools, and shell arguments that are absolute, start with a dot or contain `/.` or `:.` are
  refused (outside paths, `..`, dotfiles; a rule cannot name `*` or `?`, so `.e*` can only be
  stopped by refusing every dot-word). Gaps: opencode's grep tool runs ripgrep with `--hidden`
  and a directory as its resource, so a `.env` that no ignore file excludes can appear in its
  results; a `.env` committed to git appears in `git diff/log/show`.
- **Agent types.** v0.1 runs only the plugin's two agents (final review): `subharness-reader`
  without isolation, `subharness-editor` with `isolation: "worktree"`. opencode's `build`,
  `general`, `explore` and `plan` are refused, because their confinement would rest only on
  session-level rules that were never shown to survive a server restart. This replaces the
  "Agent types" decision above.
- **The editor** (the only agent run with isolation) gets its rules again as session rules: nothing outside the
  worktree (`external_directory`), no `execute`, no web, no edit of `.git` or of opencode project
  config (`.opencode/`, `opencode.json(c)`) in any case spelling, and **no shell by default**,
  because opencode does not check paths inside shell arguments. `SUBHARNESS_EDITOR_SHELL=true`
  gives a shell that is documented as not sandboxed.
- **Worktree escapes.** Isolation is refused when the repo tracks a symlink that is absolute,
  dangling, has a `..` segment or resolves outside. subharness's own git calls on a worktree use
  the admin dir recorded at creation (never the worktree's `.git`) with fsmonitor and hooks off.
  The worktree's `.git` bytes are recorded and checked after each run, and at startup for runs a
  server exit cut short; a changed `.git` is restored and the task marked failed.
- **Private server config.** subharness injects `formatter: false` and `lsp: false` and starts the
  server with `OPENCODE_DISABLE_PROJECT_CONFIG=1`, so project formatters, LSP servers, plugins and
  `opencode.json` don't run inside it (a plugin written into a worktree's `.opencode/plugin/`
  would otherwise run on the host).
- **Environment allowlist.** The private server no longer inherits the MCP server's whole
  environment (in Claude Code, session and messaging tokens), since opencode passes it to the shell
  tool. `opencodeEnv` (`mcp/src/env.ts`) keeps the basics, locale, proxy and CA settings,
  `OPENCODE_*`, `XDG_CONFIG_HOME` and provider credentials (key-like suffixes, AWS, Azure and
  Google Cloud settings, the other names opencode 2.4.4's providers read); names starting with
  `CLAUDE`, `CCR_`, `SUBHARNESS_` or `MCP_` are excluded. `SUBHARNESS_PASS_ENV` adds names or
  prefixes; only an exact name overrides the exclusions.
- **Model, agent and variant** are set on the session, not per prompt; the server waits for a
  directory's lazily loaded models and agents before creating a session.
- **Runs.** A nudge is an interrupt followed by a prompt; a guard stop ends `stopped` with the
  reason in `error`; `wait` on an unknown session id adopts it as `interrupted`; an explicit `cwd`
  that doesn't exist is an error; task ids are checked before use in paths; finished tasks are
  pruned at startup and on each `list`. The private server stops on SIGINT, SIGTERM, SIGHUP and
  when stdin closes, and is started again if it dies.
- **Broad project directories** (whole-plugin review, 2026-12-04). A project directory (after
  realpath) that is `/`, the home directory (`os.homedir()` or `$HOME`) or a folder above it is
  refused for every agent unless `SUBHARNESS_ALLOW_BROAD_DIR=true`. Independently, the reader's
  read and glob tools are denied well-known secret locations (`.ssh`, `.aws`, `.gnupg`, `.netrc`,
  `.config/gh`, `.claude/.credentials*`, `.docker/config.json`, `.kube`; any case spelling, any
  depth) and `/proc/*/environ` and `cmdline`; the shell already refuses dot-words and absolute
  paths. opencode's grep tool takes its search pattern as the rule resource, so no path rule
  reaches it.
- **Reader and symlinks** (2026-12-04). opencode's file tools follow symlinks, so the reader can
  read through one that leaves the project. Not refused: for a reader in a git work tree, `agent`
  adds a one-line warning naming up to 5 tracked symlinks under the project that lead outside it
  (the worktree check reused); untracked links are not checked.
- **Timeouts** (2026-12-04). Each opencode API request has a limit (`SUBHARNESS_HTTP_TIMEOUT_MS`,
  default 60 s; the event stream is not an API request and has none), reported as an error naming
  the request. `stop` waits at most 10 s for a run to settle, then marks the task `stopped` with
  the reason and frees its slot once; the abandoned run writes nothing more.
- **Taking an editor's changes** (2026-12-04). The skill has the host review the whole diff first,
  looking hard at hook and tool config (`.husky/`, `.githooks/`, `core.hooksPath`, `package.json`
  scripts, lint-staged/eslint/prettier, `Makefile`, CI), and take changes without running the
  repo's hooks: `git apply --index` of the worktree's staged diff from the user's tree, or a
  commit and merge with `core.hooksPath=/dev/null` and `--no-verify`.
- **Adopting unknown sessions** (2026-12-04). `wait` and `send_message` adopt a session the task
  list doesn't know as read-only only if it did not work under `<stateDir>/worktrees`; an expired
  editing task is refused ("start a new task"). Adopted sessions run in their own directory.
- **Editor shell on resume** (2026-12-04). `send_message` replaces an editing task's session rules
  with the current ones (`PATCH /api/session/{id}` replaces them), so turning
  `SUBHARNESS_EDITOR_SHELL` off reaches tasks started while it was on; the record stores the
  setting last applied.
- **Version** comes from `plugin.config.json` at bundle time; `mcp/package.json` has none.
- **Platforms.** Tested on Linux only; macOS and Windows are untested.
- Live tests report a free-model 429 as skipped, not failed.
- **Other harnesses and native tool shapes** (2026-12-04). The plugin now also installs into
  Gemini CLI, Antigravity, Cursor and the Agent Plugins harnesses (Codex, Copilot CLI, VS Code,
  Kiro), and the MCP server shows its tools shaped like the host harness's own subagent tools.
  See `2026-12-04-native-tool-shapes-design.md`.

## Credits

Design ideas and code adapted from `aashahin/claude-opencode-delegate` (MIT) and
`PacAnimal/opencode-subagent-for-claude` (MIT); tool shape informed by
`sebstaq/opencode-subagent-mcp`.
