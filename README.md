# subharness

[![version](https://raw.githubusercontent.com/rjstone/subharness-plugin/badges/version.svg)](https://github.com/rjstone/subharness-plugin/releases)
[![skills](https://raw.githubusercontent.com/rjstone/subharness-plugin/badges/skills.svg)](https://github.com/rjstone/subharness-plugin/tree/main/skills)
[![check](https://raw.githubusercontent.com/rjstone/subharness-plugin/badges/check.svg)](https://github.com/rjstone/subharness-plugin/actions/workflows/check.yml)
![tests](https://raw.githubusercontent.com/rjstone/subharness-plugin/badges/tests.svg)
![license](https://raw.githubusercontent.com/rjstone/subharness-plugin/badges/license.svg)

Run subagents on any model opencode can reach, from Claude Code, Codex, Gemini CLI, Copilot,
Cursor, Grok Build and other coding agents. subharness is a plugin whose Node MCP server mirrors
each harness's own subagent tools, so a task can go to a cheaper or different model while your
agent stays the orchestrator. Subagents are read-only by
default; editing happens in a separate git worktree that you review and merge yourself.

## Install

One plugin installs into several harnesses from this repository. Status: **tested** = installed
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
| Cline, Amp | manual | see "Cline and Amp" below |

The marketplace lines use [rjstone/plugin-marketplace](https://github.com/rjstone/plugin-marketplace) (marketplace name `rjstone`), which
installs the latest release and also lists the author's other plugins. This repo also carries its
own one-plugin marketplace manifest (`.claude-plugin/marketplace.json`, marketplace `subharness`):
add `rjstone/subharness-plugin` as the marketplace and install `subharness@subharness` to follow
`main` instead.

The plugin adds the MCP server `subharness` and the skill `subharness`, which tells the model when
and how to use the tools. In Claude Code the tools appear as
`mcp__plugin_subharness_subharness__agent` and so on, and the skill as `subharness:subharness`.

### Tool names by harness

The server shows its tools in the shape of the host harness's own subagent tools, so the model
uses them the way it uses its native subagents. Every shape keeps subharness's abilities (choosing
a model, read-only or worktree editing, background runs, waiting, stopping, listing, models), and
every description says that the subagent runs on an opencode model. The shape is chosen by
`SUBHARNESS_CLIENT_TYPE` (set by the plugin for Gemini CLI and Antigravity), else by Copilot's
plugin environment, else by the name the client sends when it connects, else `generic` (see
"Configuration").

| Shape | Harnesses | Tools |
|---|---|---|
| `generic` | Claude Code, Kiro, Amp, anything else | `agent`, `send_message`, `wait`, `stop`, `list`, `models` |
| `gemini` | Gemini CLI | `invoke_agent`, `wait`, `stop`, `list`, `models` |
| `codex` | Codex | `spawn_agent`, `send_input`, `wait_agent`, `close_agent`, `list_agents`, `models` |
| `copilot` | Copilot CLI, VS Code | `task`, `read_agent`, `write_agent`, `list_agents`, `stop_agent`, `models` |
| `cursor` | Cursor | `Task`, `wait`, `stop`, `list`, `models` |
| `augment` | Augment Auggie | `agent`, `get-subagent-result`, `steer-subagent`, `stop`, `list`, `models` |
| `devin` | Devin | `run_subagent`, `read_subagent`, `stop`, `list`, `models` |
| `antigravity` | Antigravity | `invoke_subagent`, `send_message`, `manage_subagents`, `wait`, `models` |
| `cline` | Cline | `spawn_agent`, `wait`, `stop`, `list`, `models` |
| `grok` | Grok Build | `spawn_subagent`, `get_command_or_subagent_output`, `kill_command_or_subagent`, `models` |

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

The "Tools" section below describes the `generic` shape; the others map their parameters onto
the same operations. A native parameter subharness can't honour (Cursor's `attachments`, Codex's
`fork_context`, `reasoning_effort`, `items` and `interrupt`) is refused with an error naming it,
and so is any unknown parameter: nothing is dropped silently.

### Cline and Amp (manual MCP setup)

Cline and Amp have no plugin form for subharness yet, so add its MCP server by hand. The server
is published on npm as `subharness-mcp`, so the command is `npx -y subharness-mcp` (Node 22.18 or
later). `npx -y subharness-mcp@<version>` pins a version; without a pin npx runs the latest. The
skill is not installed this way; the tools' own descriptions still explain how to use them.

```json
{
  "mcpServers": {
    "subharness": {
      "command": "npx",
      "args": ["-y", "subharness-mcp"]
    }
  }
}
```

Provider keys and the other settings (`SUBHARNESS_STATE_DIR`, `SUBHARNESS_CLIENT_TYPE`, ...) go in
the server's `env` in that entry (see "Keys" and the settings table below).

- **Cline CLI:** `cline mcp add subharness --yes -- npx -y subharness-mcp`. Cline gives
  an MCP call 60 seconds by default, so set `"timeout": 600` on the `subharness` entry in
  `~/.cline/data/settings/cline_mcp_settings.json`. Cline's own subagents get no MCP tools, so
  only the main agent can use subharness.
- **Amp:** `amp mcp add subharness -- npx -y subharness-mcp` (needs an Amp account).
  Amp offers MCP tools through its tool search rather than as separate tools.

Alternative without npm: clone this repo (`git clone https://github.com/rjstone/subharness-plugin`)
and run `node <repo>/mcp/dist/server.js` instead, with the full path (for example
`cline mcp add subharness --yes -- node <repo>/mcp/dist/server.js`).

Each server keeps its tasks in `$XDG_STATE_HOME/subharness` (else `~/.local/state/subharness`);
set `SUBHARNESS_STATE_DIR` in the server's environment to change that.

The npm package (`subharness-mcp`, live since `0.2.4`; `latest` is `0.2.5`) is the same server the
plugin bundles, and `npx -y subharness-mcp` starts it for any MCP client, with or without the
plugin. Releases are published staged, with provenance, after the maintainer's approval on npmjs.com.
The plugin itself keeps running its bundled copy. The server is also listed in the
[MCP Registry](https://registry.modelcontextprotocol.io) as `io.github.rjstone/subharness` (after the next release).

## Requirements

- Node 22.18 or later.
- opencode v2 (tested with 2.4.4) on the `PATH`, or named with `SUBHARNESS_OPENCODE_BIN`.
- Provider keys as environment variables or in your opencode config with `{env:...}`
  (see "Keys" below). opencode's own models (OpenCode Zen, OpenCode Go) work as usual.
- Tested on Linux. macOS should work but is untested; Windows is untested.

## Tools

| Tool | Parameters | What it does |
|---|---|---|
| `agent` | `prompt`, `description`, `subagent_type`, `model`, `run_in_background`, `isolation: "worktree"`, `cwd`, `max_turns` | Starts a subagent and returns its report (foreground) or a `task_id` (background). A foreground call that runs past `SUBHARNESS_FOREGROUND_SECONDS` moves to the background. |
| `send_message` | `task_id`, `message`, `run_in_background` | Continues a finished, stopped or interrupted task with its history (and worktree). |
| `wait` | `task_id` (one or a list), `timeout_seconds` | Returns the reports of finished tasks; a task still running shows `running`, so call `wait` again. Also waits for tasks another window runs. |
| `stop` | `task_id` | Interrupts a task and returns what it produced so far. A run that has not settled after 10 s is marked `stopped` and given up on; it may keep running inside opencode for a while, so with its slot already freed more runs than `SUBHARNESS_MAX_TASKS` can briefly be active, and a `send_message` to it right away may find the session still busy. |
| `list` | none | Tasks (newest first) with status and worktree path, and the two agent types `agent` accepts. |
| `models` | `filter` | Models opencode can use, as `provider/model` ids; free ones are marked. |

`model` takes a `provider/model[#variant]` id or loose words (`"kimi k3"`). Tasks are kept for 7
days; worktrees are never deleted automatically.

## Read-only and editing agents

- **Only subharness's own agents, with an allowlist.** v0.1 runs two agent types, and opencode's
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
  Known gaps: opencode's grep tool can't be limited by path (its permission rules match the
  search pattern, not the files searched), and it searches hidden files, so a `.env` or a key
  folder inside the project that no ignore file excludes (a project that isn't a git repo, or a
  `.env` missing from `.gitignore`) can show up in grep results. The glob tool's rules likewise
  match its pattern, so a broad pattern still lists the file names (names only, not contents)
  inside such a key folder within the project; outside the project the outside-directory check
  still applies. Grep's `path` argument can also point at `.git` (or any folder in the project), so
  grep can show `.git/config` contents, a known gap like `.env`. And a `.env` committed to git
  shows up in `git diff`, `git log -p` and `git show` output.
- **Editing (`isolation: "worktree"`, type `subharness-editor`).** subharness creates a
  git worktree from the project's HEAD on a new `subharness/...` branch, in the plugin's data
  folder, and runs the agent there. The report lists the changed files; changes are left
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

## Server modes

`SUBHARNESS_SERVER` chooses the opencode server:

- `private` (default): subharness starts its own `opencode serve` on a free local port, at low
  priority, and stops it when the MCP server exits. It keeps its own data, state and cache under
  the plugin data folder, and uses your opencode config (providers, models, MCP servers) from
  your global config folder. In this mode subharness injects its two agents, turns off opencode
  formatters and LSP servers, and ignores project config (`.opencode/` folders and
  `opencode.json` in the project), because a project plugin would run inside the server.
  Several Claude Code windows each start their own MCP server and private opencode server on
  the same plugin data folder. They share one opencode database and one task list: `list` and
  `wait` show every window's tasks, a restart marks interrupted only the tasks whose window is
  gone, and `send_message` and `stop` refuse a task that another open window is running.
- `shared`: use opencode's shared background service.
- an `http(s)://` URL: an opencode server elsewhere.

In `shared` and URL modes subharness cannot add its agents or enforce the read-only rules, so
`subharness-reader` and `subharness-editor` are refused there unless you define agents with those
names in your own opencode config; they then run with your definitions and that server's config
(formatters, LSP and project plugins included). The editor's session rules still apply.

### Keys

Keys saved with `opencode auth login` live in opencode's database under its data folder. The
private server has its own data folder, so it **does not see those keys**. Give providers their
keys through environment variables (the ones opencode reads, for example `OPENROUTER_API_KEY`) or
in your opencode config as `"apiKey": "{env:MY_KEY}"`. opencode's own models need no key.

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

### Free models

opencode's free models are rate-limited. A `free-limit` / HTTP 429 error fails the task with the
provider's message; subharness does not switch models for you.

## Configuration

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
| `SUBHARNESS_PASS_ENV` | none | extra variables for the private opencode server (names, or prefixes ending in `*`; see "Keys") |
| `SUBHARNESS_ALLOW_BROAD_DIR` | `false` | allow `/`, your home folder or a folder above it as the project directory |
| `SUBHARNESS_CLIENT_TYPE` or `--client-type` | detected (environment markers, then the client's name; else `generic`) | tool shape: `generic`, `gemini`, `codex`, `copilot`, `cursor`, `augment`, `devin`, `antigravity`, `cline`, `grok`, or a harness name (`claude`, `claude-code`, `kiro`, `amp`, `vscode`, `vs-code`, `auggie`, `agy`); the command-line argument wins |
| `SUBHARNESS_STATE_DIR` | set by the plugin to its data folder (`${CLAUDE_PLUGIN_DATA}` in Claude Code); unset: `$XDG_STATE_HOME/subharness`, `~/.local/state/subharness` or `%LOCALAPPDATA%\subharness` | registry, worktrees and the private server's state |

When an MCP server exits, its running tasks are marked `interrupted` when the next server starts;
`send_message` resumes one.

## Setup script

To prepare a machine or a cloud container before the primary harness starts (a setup script, a
dotfiles step, a CI job), configure subharness with shell commands; nothing needs the harness to
be running. subharness reads two things: its environment, which it inherits from the harness, and
the global opencode config, which its private opencode server reads (`$XDG_CONFIG_HOME/opencode/`,
by default `~/.config/opencode/`; project config is ignored, see "Server modes").

```sh
# 1. opencode v2 on the PATH (or point SUBHARNESS_OPENCODE_BIN at it)
npm install -g @opencode/cli

# 2. Providers opencode doesn't ship, plus any per-provider settings. Providers it already knows
#    (see `opencode models`) need no entry unless you change something, such as a header.
mkdir -p "${XDG_CONFIG_HOME:-$HOME/.config}/opencode"
cat > "${XDG_CONFIG_HOME:-$HOME/.config}/opencode/opencode.json" <<'EOF'
{
  "$schema": "https://opencode.ai/config.json",
  "providers": {
    "myprov": {
      "name": "My provider",
      "package": "aisdk:@ai-sdk/openai-compatible",
      "env": ["MYPROV_API_KEY"],
      "settings": { "baseURL": "https://api.example.com/v1" },
      "models": { "some-model": {} }
    },
    "openrouter": { "headers": { "X-Extra-Header": "value" } }
  }
}
EOF

# 3. Settings, exported in the shell that starts the harness (or a profile file it reads)
export SUBHARNESS_MODEL=myprov/some-model
export SUBHARNESS_PREFERRED_PROVIDERS=myprov,opencode
export SUBHARNESS_MAX_TASKS=2

# 4. Check what opencode sees (a private server, like subharness uses)
opencode models --standalone | grep '^myprov/'
```

- Keys: the private server gets variables ending in `_API_KEY`, `_API_TOKEN` and the other
  provider names listed under "Keys"; anything else needs `SUBHARNESS_PASS_ENV`. Keep keys out of
  the script and the config file: set them in your secret store or the environment's settings,
  and refer to them with `env` (as above) or `"apiKey": "{env:MY_KEY}"`.
- Hosted environments with a setup script (cloud agent sessions): the script usually runs as
  root before the session, so `~` is root's home. Put variables in the environment's own
  settings rather than `export` lines, which end with the script. If an egress proxy adds
  provider credentials for you, set each key variable to a placeholder so opencode offers the
  provider, and allow the provider's API host in the network settings.
- Model ids in settings are `provider/model` as `opencode models` prints them (a provider's own
  id may contain a `/` too, as in `cline-pass/cline-pass/kimi-k3`).

## Credits

Code and ideas adapted from
[aashahin/claude-opencode-delegate](https://github.com/aashahin/claude-opencode-delegate) (MIT)
and [PacAnimal/opencode-subagent-for-claude](https://github.com/PacAnimal/opencode-subagent-for-claude)
(MIT). Tool shape informed by
[sebstaq/opencode-subagent-mcp](https://github.com/sebstaq/opencode-subagent-mcp).

## Licence

MIT. See [LICENSE](LICENSE).
