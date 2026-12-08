# subharness reference

The details behind the [README](README.md): install notes per harness, how the tool shape is chosen,
every tool parameter, the exact rules of the read-only and editing agents, and every setting.

## Install, harness by harness

Status: **tested** = installed
and used; **install tested** = the plugin installs (in Gemini CLI and Codex its MCP server also
started and listed its tools; a real run needs a model key or account, and in Antigravity and
Kiro the MCP server needs a login, so runtime is untested there; Copilot CLI starts it without a
login in its own-provider mode); **untested** =
generated from the harness's docs, not yet installed; **manual** = add the MCP server by hand
(below).

| Harness | Status | Install |
|---|---|---|
| Claude Code | tested | `/plugin marketplace add rjstone/plugin-marketplace`, then `/plugin install subharness@rjstone` |
| Gemini CLI | install tested | `gemini extensions install https://github.com/rjstone/subharness-plugin` (non-interactive installs need `GEMINI_CLI_TRUST_WORKSPACE=true` and `--consent`) |
| Antigravity | install tested | `agy plugin install https://github.com/rjstone/subharness-plugin` |
| Codex | install tested | `codex plugin marketplace add rjstone/plugin-marketplace`, then `codex plugin add subharness@rjstone` (or pick it in `/plugins`) |
| Copilot CLI | install and tool listing tested (own-provider mode) | `copilot plugin marketplace add rjstone/plugin-marketplace`, then `copilot plugin install subharness@rjstone` |
| Kiro | install tested | tested: `kiro-cli powers install <path to a clone>`; from Kiro's docs (untested): Powers panel > Add Custom Power > `https://github.com/rjstone/subharness-plugin` |
| Grok Build Terminal UI | install and MCP tested (no-login headless run) | `grok plugin install https://github.com/rjstone/subharness-plugin --trust` (installs a copy). For development, link a clone instead: `ln -s <clone> ~/.grok/plugins/subharness` (or `.grok/plugins/` in a project); a link there is loaded live |
| Cursor / Grok Build Agents Window | MCP starts (no login, headless) | copy a clone to `~/.cursor/plugins/local/subharness` (a real folder: a symlink to a clone elsewhere is skipped), then reload the window |
| Augment Auggie | installed in Phase A; runtime untested | `auggie plugin marketplace add rjstone/plugin-marketplace`, then enable it with `"enabledPlugins": {"subharness@rjstone": true}` in Auggie's `settings.json` (the skill loaded; the MCP server did not start in a headless run without a model session) |
| Devin | untested | `devin plugins install rjstone/subharness-plugin` |
| VS Code | untested | setting `chat.plugins.marketplaces`: `["rjstone/plugin-marketplace"]` |
| Cline, Amp | manual | see "Other MCP clients" below |

The plugin adds the MCP server `subharness` and the skill `subharness`, which tells the model when
and how to use the tools. In Claude Code the tools appear as
`mcp__plugin_subharness_subharness__agent` and so on, and the skill as `subharness:subharness`.

The marketplace lines in the README use [rjstone/plugin-marketplace](https://github.com/rjstone/plugin-marketplace)
(marketplace name `rjstone`), which installs the latest release and also lists the author's other
plugins. This repo also carries its own one-plugin marketplace manifest
(`.claude-plugin/marketplace.json`, marketplace `subharness`): add `rjstone/subharness-plugin` as the
marketplace and install `subharness@subharness` to follow `main` instead.

## Other MCP clients

Cline and Amp have no plugin form for subharness yet, so their users (and any other MCP client) add
the server by hand with `npx -y subharness-mcp` (see the README). `npx -y subharness-mcp@<version>`
pins a version; without a pin npx runs the latest.

Provider keys and the other settings (`SUBHARNESS_STATE_DIR`, `SUBHARNESS_CLIENT_TYPE`, ...) go in
the server's `env` in that entry (see "Keys and the environment" and "Settings" below).

- **Cline CLI:** `cline mcp add subharness --yes -- npx -y subharness-mcp`. Cline gives
  an MCP call 60 seconds by default, so set `"timeout": 600` on the `subharness` entry in
  `~/.cline/data/settings/cline_mcp_settings.json`. Cline's own subagents get no MCP tools, so
  only the main agent can use subharness.
- **Amp:** `amp mcp add subharness -- npx -y subharness-mcp` (needs an Amp account).
  Amp offers MCP tools through its tool search rather than as separate tools.

Alternative without npm: clone this repo (`git clone https://github.com/rjstone/subharness-plugin`)
and run `node <repo>/mcp/dist/server.js` instead, with the full path (for example
`cline mcp add subharness --yes -- node <repo>/mcp/dist/server.js`).

Every server, plugin or not, keeps its files in the same places ([Where subharness keeps
things](#where-subharness-keeps-things)); set `SUBHARNESS_STATE_DIR` in the server's environment to
put them all somewhere else.

The npm package `subharness-mcp` is the same server the plugin bundles; the plugin itself keeps
running its bundled copy. Releases are published staged, with provenance, after the maintainer's
approval on npmjs.com, and listed in the [MCP Registry](https://registry.modelcontextprotocol.io)
as `io.github.rjstone/subharness`.

## How the tool shape is chosen

The server shows its tools in the shape of the host harness's own subagent tools, so the model
uses them the way it uses its native subagents. Every shape keeps subharness's abilities (choosing
a model, read-only or worktree editing, background runs, waiting, stopping, listing, models), and
every description says that the subagent runs on an opencode model. The shape is chosen by
`SUBHARNESS_CLIENT_TYPE` (set by the plugin for Gemini CLI and Antigravity), else by Copilot's
plugin environment, else by the name the client sends when it connects, else `generic` (see
"Settings").

The Grok Build Terminal UI (`grok`, xAI's CLI) is detected by its client name, `grok-shell-<server name>` (verified live: `grok-shell-subharness`
for the plugin; any name a user gives the server matches the `grok-shell-` prefix). Its tool-name prefix is
`subharness__` (so `subharness__spawn_subagent`), as in Cline, and Grok reaches MCP tools through its
`search_tool` and `use_tool`, so the model finds them by searching. `spawn_subagent` runs in the background
by default; `isolation: "none"` (or none) is a read-only reader, `"worktree"` an editor in a git worktree.
The Grok Build Agents Window is the renamed Cursor desktop app; it and the legacy `cursor-agent` CLI
use the Cursor plugin form and the `cursor` shape. The app sends the client name `cursor-vscode`
(verified with Cursor 3.32.25), which selects the `cursor` shape. The `cursor-agent` CLI creates its MCP
client as `Cursor` (read from its 2026.12.02 bundle, not seen live), which selects it too.

Devin reads the shared `.mcp.json`, which names no harness, and its client name is not confirmed
yet: set `SUBHARNESS_CLIENT_TYPE=devin` in the server's environment to get its shape (otherwise it
gets `generic`). Augment is detected by its client name.

The "Tools (`generic` shape)" section below describes the `generic` shape; the others map their parameters onto
the same operations. A native parameter subharness can't honour (Cursor's `attachments`, Codex's
`fork_context`, `reasoning_effort`, `items` and `interrupt`) is refused with an error naming it,
and so is any unknown parameter: nothing is dropped silently.

## Tools (`generic` shape)

| Tool | Parameters | What it does |
|---|---|---|
| `agent` | `prompt`, `description`, `subagent_type`, `model`, `run_in_background`, `isolation: "worktree"`, `cwd`, `max_turns` | Starts a subagent and returns its report (foreground) or a `task_id` (background). A foreground call that runs past `SUBHARNESS_FOREGROUND_SECONDS` moves to the background. |
| `send_message` | `task_id`, `message`, `run_in_background` | Continues a finished, stopped or interrupted task with its history (and worktree). |
| `wait` | `task_id` (one or a list), `timeout_seconds` | Returns the reports of finished tasks; a task still running shows `running`, so call `wait` again. Also waits for tasks another window runs. |
| `stop` | `task_id` | Interrupts a task and returns what it produced so far. A run that has not settled after 10 s is marked `stopped` and given up on; it may keep running inside opencode for a while, so with its slot already freed more runs than `SUBHARNESS_MAX_TASKS` can briefly be active, and a `send_message` to it right away may find the session still busy. |
| `list` | none | Tasks (newest first) with status and worktree path, and the two agent types `agent` accepts. |
| `models` | `filter` | Models opencode can use, as `provider/model` ids; free ones are marked. A provider with no key can still list models, so this cannot say whether one works: use `config`. |
| `config` | `provider`, `all` | Read-only report of the configuration the server sees (see "The `config` tool" below). |

`model` takes a `provider/model[#variant]` id or loose words (`"kimi k3"`). Tasks are kept for 7
days; worktrees are never deleted automatically.

## Read-only and editing agents

- **Only subharness's own agents, with an allowlist.** subharness runs two agent types, and opencode's
  permission rules, not the prompt, enforce what each may do. Each agent's rules first deny every
  tool, then allow only what it needs: opencode's `read`, `glob`, `grep` and `skill`, plus the
  shell and editing tools below. Everything else stays unavailable: tools from MCP servers in your
  opencode config, custom and plugin tools, Code Mode (`execute`), the web, sub-subagents and
  `question` (nobody could answer it). opencode's own agents (`build`, `general`, `explore`,
  `plan`) are refused.
- **Read-only (default, `subharness-reader`).** No edit or write tool. It is confined to the
  project directory: opencode's file tools refuse paths outside it, but they follow symlinks
  without checking where they lead, so a symlink in the project that points elsewhere is a way
  out (when the project is a git repository, `agent` warns about tracked links that leave it;
  untracked links are not checked). `.env` files (any case, any folder; `.env.example` excepted)
  are refused to the read tool, and well-known key folders and files (`.ssh`, `.aws`,
  `.gnupg`, `.netrc`, `.config/gh`, `.claude/.credentials*`, `.docker/config.json`, `.kube`, and a
  repo's `.git/config` and `.git/config.worktree`, where a remote URL can hold a token) and
  `/proc/*/environ` and `cmdline` to the read tool (and to glob patterns that name them). The shell runs
  only `ls`, `cat`, `head`, `wc`, `pwd`, `git status`, `git log`, `git diff` and `git show`, with
  plain arguments: quotes, `\`, `$`, `=`, `~`, braces, brackets, redirects, pipes and command
  chaining are refused; so are arguments that are absolute paths or start with a dot (`..`, `./x`,
  `.env`, `.github`) or contain `/.`, and git options that write files or run programs
  (`--output`, `--ext-diff`, `--textconv`, `-c`, `-C`, `--no-index`, pager options and a few more;
  their long prefixes, so for example `git log --oneline` and `git status --short` are refused
  too, use `-s`). Searching uses opencode's glob and grep tools.

- **Editing (`isolation: "worktree"`, type `subharness-editor`).** subharness creates a
  git worktree from the project's HEAD on a new `subharness/...` branch, in
  `.subharness/worktrees/<id>` at the root of the project's repo, and runs the agent there. The report lists the changed files; changes are left
  uncommitted for you to review and merge. The editor may read, search, edit and write only
  inside the worktree (its rules are also set on the session): no path outside it, no `.env`
  reads, no edit of `.git` or of opencode project config (`.opencode/`, `opencode.json(c)`) in any
  case spelling. Only `subharness-reader` runs without isolation, and only `subharness-editor`
  with it.
- **Editing agents have no shell by default**, so they cannot run builds, tests or linters.
  `SUBHARNESS_EDITOR_SHELL=true` gives them a shell that is **not sandboxed**: opencode does not
  check paths inside shell arguments, so a command can read or write anywhere your user can.
  Turn it on only for models and prompts you trust.
- Isolation is refused for a repository that tracks a symlink pointing outside the repo (an
  absolute target, a `..` segment, or a link that resolves outside).
- Not a git repository: editing is refused; read-only works anywhere except in `/`, your home
  folder or a folder above it, which are refused for every agent unless
  `SUBHARNESS_ALLOW_BROAD_DIR=true`.
- **Review before you take an editor's changes.** Check the diff first, especially files that run
  code when you commit or use tools in the repo (git hooks such as `.husky/` or `.githooks/`,
  `package.json` scripts, lint-staged, eslint or prettier config, `Makefile`, CI files). The
  skill's "Review and merge a worktree" section has commands that take the changes without
  running the repo's hooks.

### Known gaps

- opencode's grep tool can't be limited by path (its permission rules match the search pattern,
  not the files searched), and it searches hidden files, so a `.env` or a key folder inside the
  project that no ignore file excludes (a project that isn't a git repo, or a `.env` missing from
  `.gitignore`) can show up in grep results.
- Grep's `path` argument can also point at `.git` (or any folder in the project), so grep can show
  `.git/config` contents, a known gap like `.env`.
- The glob tool's rules likewise match its pattern, so a broad pattern still lists the file names
  (names only, not contents) inside such a key folder within the project; outside the project the
  outside-directory check still applies.
- A `.env` committed to git shows up in `git diff`, `git log -p` and `git show` output.

## Server modes

`SUBHARNESS_SERVER` chooses the opencode server:

- `private` (default): subharness starts its own `opencode serve` on a free local port, at low
  priority, and stops it when the MCP server exits. It keeps its own data, state and cache in
  folders named `subharness` ([Where subharness keeps things](#where-subharness-keeps-things)), and
  uses your opencode config (providers, models, MCP servers) from your global config folder, with
  `~/.config/subharness/opencode.json` laid over it. In this mode subharness injects its two agents, turns off opencode
  formatters and LSP servers, and ignores project config (`.opencode/` folders and
  `opencode.json` in the project), because a project plugin would run inside the server.
  Several harness windows (any mix of harnesses) each start their own MCP server and private
  opencode server on the same folders. They share one opencode database and one task list: `list` and
  `wait` show every window's tasks, a restart marks interrupted only the tasks whose window is
  gone, and `send_message` and `stop` refuse a task that another open window is running.
- `shared`: use opencode's shared background service.
- an `http(s)://` URL: an opencode server elsewhere.

In `shared` and URL modes subharness cannot add its agents or enforce the read-only rules, so
`subharness-reader` and `subharness-editor` are refused there unless you define agents with those
names in your own opencode config; they then run with your definitions and that server's config
(formatters, LSP and project plugins included). The editor's session rules still apply.

## Where subharness keeps things

The same for every harness and the terminal (`XDG_*_HOME` respected when set):

| Path | What |
|---|---|
| `~/.config/subharness/opencode.json` | the private server's own config, laid over `~/.config/opencode` |
| `~/.local/share/subharness/opencode/` | the private server's data, including the keys saved with `auth` |
| `~/.local/state/subharness/tasks.json` | the task list, shared by every harness |
| `~/.local/state/subharness/opencode/`, `~/.cache/subharness/opencode/` | the private server's state and cache |
| `<repo>/.subharness/worktrees/<id>` | editing tasks' worktrees (their git data stays in `.git/worktrees/`) |

The extra `opencode` level is opencode's own: it adds that name to each folder it is given. On
Windows the folders are `%LOCALAPPDATA%\subharness` (state, and the server's data, state and cache
under `opencode\`) and `%APPDATA%\subharness` (config). `SUBHARNESS_STATE_DIR` moves all of them
except worktrees.

The first editing task in a repo adds `.subharness/` to `.git/info/exclude` (the repo's local
ignore list, never committed; for a repo that is itself a linked worktree, the main repo's), so
`git status` stays clean. `.gitignore` is never touched. The worktrees are meant to be seen:
review or remove them like any worktree (`git worktree list`, `git worktree remove`).

Versions before 0.5 kept keys, tasks and worktrees in the harness's plugin data folder. Nothing is
moved: `config` says when keys or tasks are still there and prints a command to copy the keys.
Old worktrees keep working where they are.

Hosts that gate subagent tools by name (for example a PreToolUse hook) should match subharness's
too: `mcp__plugin_subharness_.*__(agent|send_message)` in Claude Code.

## Keys and the environment

The private server keeps its own saved keys, in its own data folder, so it **does not see keys
saved with your own `opencode auth login`**. There are three ways to give a provider a key; a key
never belongs in the chat, the MCP config or the opencode config file:

1. **An environment variable** the provider reads (for example `OPENROUTER_API_KEY`), set in the
   environment of the program that runs the MCP server. A custom provider names its variables in
   `env`. A literal `"apiKey": "{env:MY_KEY}"` in the config works too.
2. **The `auth` command**, run in a terminal (below): the key goes straight into the private
   server's store.
3. **A placeholder `apiKey`** only where a proxy injects the real credential or the provider needs
   no key (`"settings": { "apiKey": "placeholder" }`).

opencode's own models need no key.

### The `config` tool

`config` is read-only: no argument changes anything, so a harness can approve it once. Arguments
(both optional): `provider` (words; lists known providers whose id or name contains them, at most
50 lines) and `all` (the whole catalogue of about 340 providers, roughly 4,000 tokens). The report:

1. **Settings in effect**: the subharness settings that are set (a URL's `user:password@` is
   removed). Any other variable starting `SUBHARNESS_` is listed by name only, with no value.
2. **Where things are**: the opencode binary and version, the file to edit to add or change a
   provider (from opencode's own report of its config folder; `(a guess)` is printed if opencode
   could not say; opencode is then asked with `opencode debug paths`, which may create empty
   config and cache folders), the other config layers (`OPENCODE_CONFIG` and `OPENCODE_CONFIG_DIR`
   by name only), and the private data and state folders.
3. **Environment, by name only**: variables set here but not passed on, whose exact name some
   provider expects, with the fix (`SUBHARNESS_PASS_ENV`). Names the filter excludes on purpose
   (`CLAUDE*`, `CCR_*`, `MCP_*`, `SUBHARNESS_*`) and names no provider reads are never mentioned.
   Never a value, a length or a prefix.
4. **Providers in play**, each with its model count and one status: `connected via env NAME`,
   `connected via saved credential`, `key set in the config file`, `not connected: expects NAME`, or
   `no key to check (may still work)` (a provider that needs no key, or whose key a proxy adds). A
   `"apiKey": "{env:NAME}"` is resolved by opencode while it loads the config: if `NAME` is not
   passed to the private server it becomes empty and the provider shows `no key to check`. Prefer
   `env: ["NAME"]` on a custom provider, which `config` can report.
5. **How to add a provider or a key**: a snippet for a custom provider and the exact terminal
   command for `auth` (with `SUBHARNESS_STATE_DIR` only if you set it). Keys or tasks still in an
   older install's plugin data folder are pointed out, with a command to copy the keys. For `shared` and URL servers it says to use
   `opencode auth login` against that server instead, since `auth` only reaches the private one.

If opencode cannot be reached, sections 1, 2 and 5 are still returned, with one line saying why
(section 3 needs opencode's list of provider variables, so it is missing then). The first call
after a start waits a few seconds for opencode's provider lists to finish loading.
The tool never reads opencode's credential endpoint or `auth export`, and never reads the
`settings` of a provider beyond whether an `apiKey` is set. Statuses are a guide, not a test: for
example a Bedrock provider can work from AWS credentials although `AWS_BEARER_TOKEN_BEDROCK` is
missing. Check with a small `agent` run.

### The `auth` command

```sh
npx -y subharness-mcp auth login [provider]    # opencode asks for the key in the terminal
npx -y subharness-mcp auth list                # what the private server has saved
npx -y subharness-mcp auth logout [provider]
npx -y subharness-mcp auth import <name>...    # copy from your normal opencode store
npx -y subharness-mcp auth import --all
```

Each runs opencode's own `auth` command against the private server's folders, so a key is typed to
(or piped between) opencode processes and never passes through subharness or an agent. A running
subharness server sees a new key at once; no restart is needed. `import` is a **copy** made
now (later changes in your own store are not followed), one `auth export | auth import` pipe per
name, and it fails (nonzero exit) if opencode imports nothing or does not say what it imported: a key
that only comes from an environment variable is not a saved credential. If a list of names fails
partway, the message names the ones already copied. Only opencode's "Imported N credentials" line
is shown; the rest of its output is not. `auth export` is not offered because it prints
secrets. With `SUBHARNESS_SERVER` set to `shared` or a URL, `auth` refuses and points to
`opencode auth login`. If you set `SUBHARNESS_STATE_DIR` or
`SUBHARNESS_OPENCODE_BIN` for the MCP server, set them for the command too, exactly as `config` prints it. On Windows `config` prints a
cmd.exe and a PowerShell form. `login` was run by hand under a
pseudo-terminal in a Linux sandbox for a key-entry provider (no automated test covers it); OAuth
providers were not tested.

### Where opencode reads configuration

| Layer | Where | Notes |
|---|---|---|
| Global config | `$XDG_CONFIG_HOME/opencode/` else `~/.config/opencode/` (`config` prints the real path, which also covers macOS and Windows) | `opencode.json` (or `.jsonc`); changes are picked up by a running server at once |
| subharness config | `~/.config/subharness/opencode.json` (or `.jsonc`), given as `OPENCODE_CONFIG` | private mode; laid over the global config, its settings win. Only this one file is read from that folder |
| Inline config | built by subharness | its two agents, formatter and LSP off, merged over any `OPENCODE_CONFIG_CONTENT` in the environment |
| `OPENCODE_CONFIG_DIR` | environment | replaces the global config folder (checked with 2.4.5); your own `OPENCODE_CONFIG` is replaced by subharness's file in private mode |
| Project config | `.opencode/`, `opencode.json` in a project | ignored in private mode |
| Saved keys | `~/.local/share/subharness/opencode/` | plaintext rows in opencode's database, mode 0600; `.env` files are not read by opencode |

The private server gets **only part of the MCP server's environment**, because opencode hands
its environment to the shell tool, where a subagent could read it: the basics (`PATH`, `HOME`,
`USER`, `SHELL`, temp folders, `TZ`, `TERM`, `LANG`, `LC_*` and the Windows equivalents), proxy
and CA settings, `OPENCODE_*` and `XDG_CONFIG_HOME`, and provider settings: names ending in
`_API_KEY`, `_API_TOKEN`, `_ACCESS_KEY_ID`, `_SECRET_ACCESS_KEY` or `_BASE_URL`, the Azure
resource names, the AWS and Google Cloud settings, and the other variables opencode's built-in providers read (for example
`HF_TOKEN`, `GITLAB_TOKEN`, `COPILOT_GITHUB_TOKEN`). Names starting with `CLAUDE`, `CCR_`, `MCP_`
or `SUBHARNESS_` are never passed by these rules, so the host's session tokens stay out; so are
`GITHUB_TOKEN` and any other variable not listed. To pass more, set `SUBHARNESS_PASS_ENV` to a
comma-separated list of names, each optionally ending in `*` for a prefix (`MY_KEY,CORP_*`). An
exact name there is passed even if it starts with an excluded prefix (for example
`CLAUDE_CODE_USE_BEDROCK`, which opencode reads); a `*` entry never matches excluded names.
Every passed variable, provider keys and all `OPENCODE_*` included, can be read by an editor
whose shell is turned on (`SUBHARNESS_EDITOR_SHELL`). SSH agent forwarding (`SSH_AUTH_SOCK`) and
git's environment settings are not passed, so git over SSH does not work in that shell.

## Free models

opencode's free models are rate-limited. A `free-limit` / HTTP 429 error fails the task with the
provider's message; subharness does not switch models for you.

## Settings

Set these in the MCP server's environment (for Claude Code, the shell you start it from).

| Variable | Default | Meaning |
|---|---|---|
| `SUBHARNESS_SERVER` | `private` | `private`, `shared` or an `http(s)://` URL |
| `SUBHARNESS_OPENCODE_BIN` | `opencode` | the opencode binary |
| `SUBHARNESS_MODEL` | none | default model for every agent (else opencode's default) |
| `SUBHARNESS_READ_MODEL` | none | default model for read-only runs when no `model` is given |
| `SUBHARNESS_PREFERRED_PROVIDERS` | none | comma-separated providers preferred when a loose model name matches several; variants of one model differing only by a non-numeric `:tag` (`:free`, `:tee`) or by case count as one model and the plain id wins (`:8b`, `:70b` are different models) |
| `SUBHARNESS_FOREGROUND_SECONDS` | `45` | foreground calls move to the background after this; also `wait`'s limit |
| `SUBHARNESS_IDLE_TIMEOUT` | `900` | stop a run with no events for this many seconds (0 = off); a guard stop (idle, hard timeout) waits at most about 5 s for opencode and returns an empty report if opencode does not answer. Like `stop`, it may leave the turn running inside opencode for a while: a later `send_message` to the task waits (queued, up to about `SUBHARNESS_HTTP_TIMEOUT_MS`) for an interrupt this window's server sent and has not seen answered, whether from an idle or hard-timeout stop, a nudge or `stop`; a task adopted from another window has no such record. A run ignores events until its own turn has started. A turn that ends before its first step fails with "the turn ended without an answer" |
| `SUBHARNESS_TIMEOUT` | `0` | hard limit on a run's seconds (0 = off) |
| `SUBHARNESS_LOOP_COMPACTIONS` | `2` | editing: context compactions without an edit before a nudge |
| `SUBHARNESS_STALL_STEPS` | `40` | editing: steps without an edit before a nudge |
| `SUBHARNESS_READ_STEPS` | `30` | read-only: steps before it is told to answer |
| `SUBHARNESS_MAX_NUDGES` | `4` | nudges before the run is stopped |
| `SUBHARNESS_MAX_TASKS` | `4` | tasks running at once; more are queued |
| `SUBHARNESS_LOW_PRIORITY` | `true` | run the private server at low CPU priority |
| `SUBHARNESS_EDITOR_SHELL` | `false` | give editing agents a shell (not sandboxed, see above) |
| `SUBHARNESS_MAX_OUTPUT` | `40000` | characters of a report returned (0 = no cap) |
| `SUBHARNESS_HTTP_TIMEOUT_MS` | `60000` | limit on each request to opencode's API (not the event stream of a run) |
| `SUBHARNESS_PASS_ENV` | none | extra variables for the private opencode server (names, or prefixes ending in `*`; see "Keys and the environment") |
| `SUBHARNESS_ALLOW_BROAD_DIR` | `false` | allow `/`, your home folder or a folder above it as the project directory |
| `SUBHARNESS_CLIENT_TYPE` or `--client-type` | detected (environment markers, then the client's name; else `generic`) | tool shape: `generic`, `gemini`, `codex`, `copilot`, `cursor`, `augment`, `devin`, `antigravity`, `cline`, `grok`, or a harness name (`claude`, `claude-code`, `kiro`, `amp`, `vscode`, `vs-code`, `auggie`, `agy`); the command-line argument wins |
| `SUBHARNESS_STATE_DIR` | unset: the folders in [Where subharness keeps things](#where-subharness-keeps-things) | set: the task list, `config/opencode.json` and the private server's `opencode/{data,state,cache}` all go under it |
| `SUBHARNESS_LEGACY_DIR` | set by the plugin to its data folder (`${CLAUDE_PLUGIN_DATA}` in Claude Code) | where versions before 0.5 kept keys and tasks; only checked so `config` can point out what is left there |

When an MCP server exits, its running tasks are marked `interrupted` when the next server starts;
`send_message` resumes one.

## Setup script notes

- Keys: the private server gets variables ending in `_API_KEY`, `_API_TOKEN` and the other
  provider names listed under "Keys and the environment"; anything else needs `SUBHARNESS_PASS_ENV`. Keep keys out of
  the script and the config file: set them in your secret store or the environment's settings,
  and refer to them with `env` (as in the README's setup script) or `"apiKey": "{env:MY_KEY}"`.
- Hosted environments with a setup script (cloud agent sessions): the script usually runs as
  root before the session, so `~` is root's home. Put variables in the environment's own
  settings rather than `export` lines, which end with the script. If an egress proxy adds
  provider credentials for you, set each key variable to a placeholder so opencode offers the
  provider, and allow the provider's API host in the network settings.
- Model ids in settings are `provider/model` as `opencode models` prints them (a provider's own
  id may contain a `/` too, as in `cline-pass/cline-pass/kimi-k3`).
