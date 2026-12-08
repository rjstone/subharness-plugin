# subharness

[![version](https://raw.githubusercontent.com/rjstone/subharness-plugin/badges/version.svg)](https://github.com/rjstone/subharness-plugin/releases)
[![skills](https://raw.githubusercontent.com/rjstone/subharness-plugin/badges/skills.svg)](https://github.com/rjstone/subharness-plugin/tree/main/skills)
[![check](https://raw.githubusercontent.com/rjstone/subharness-plugin/badges/check.svg)](https://github.com/rjstone/subharness-plugin/actions/workflows/check.yml)
![tests](https://raw.githubusercontent.com/rjstone/subharness-plugin/badges/tests.svg)
![license](https://raw.githubusercontent.com/rjstone/subharness-plugin/badges/license.svg)

Run subagents on any model opencode can reach, from Claude Code, Codex, Gemini CLI, Copilot,
Cursor, Grok Build and other coding agents. Your agent stays the orchestrator and hands a task to
a cheaper or different model, using tools shaped like its own subagent tools.

- **Any model opencode knows:** pick one per task by its `provider/model` id or by loose words
  (`"kimi k3"`), or set a default.
- **Read-only by default.** An editor (`role: editor`) must say `worktree: true` (a separate git
  worktree to review and merge) or `false` (edits your directory); its shell (`shell`) is OS-sandboxed
  by default.
- **Background runs:** start several tasks, wait for them, stop them, or continue a finished one
  with its history. Several windows share one task list.
- **Feels native:** in each harness the tools mirror its own subagent tools (see "Tools in each
  harness").

subharness is a plugin (an MCP server plus a skill that tells the model when to use it). The
server is also on npm as `subharness-mcp` for any other MCP client.

## Install

| Harness | Status | Install |
|---|---|---|
| Claude Code | tested | `/plugin marketplace add rjstone/plugin-marketplace`, then `/plugin install subharness@rjstone` |
| Codex | installs | `codex plugin marketplace add rjstone/plugin-marketplace`, then `codex plugin add subharness@rjstone` |
| Copilot CLI | installs | `copilot plugin marketplace add rjstone/plugin-marketplace`, then `copilot plugin install subharness@rjstone` |
| Gemini CLI | installs | `gemini extensions install https://github.com/rjstone/subharness-plugin` |
| Antigravity | installs | `agy plugin install https://github.com/rjstone/subharness-plugin` |
| Grok Build Terminal UI | installs | `grok plugin install https://github.com/rjstone/subharness-plugin --trust` |
| Cursor / Grok Build Agents Window | installs | copy a clone to `~/.cursor/plugins/local/subharness`, then reload the window |
| Kiro | installs | `kiro-cli powers install <path to a clone>` (or, untested: Powers panel > Add Custom Power > `https://github.com/rjstone/subharness-plugin`) |
| Augment Auggie | installs | `auggie plugin marketplace add rjstone/plugin-marketplace`, then enable `subharness@rjstone` |
| Devin | untested | `devin plugins install rjstone/subharness-plugin` |
| VS Code | untested | setting `chat.plugins.marketplaces`: `["rjstone/plugin-marketplace"]` |
| Cline, Amp, other MCP clients | manual | see "Other MCP clients" below |

**tested** = used for real work; **installs** = the plugin installs, but it hasn't been run with a
model in that harness yet; **untested** = built from the harness's docs.
Per-harness notes are in [REFERENCE.md](REFERENCE.md#install-harness-by-harness).

The marketplace lines use [rjstone/plugin-marketplace](https://github.com/rjstone/plugin-marketplace),
which installs the latest release. To follow `main` instead, add `rjstone/subharness-plugin` as the
marketplace and install `subharness@subharness`.

### Other MCP clients

Add the server by hand; it runs from npm:

```json
{
  "mcpServers": {
    "subharness": { "command": "npx", "args": ["-y", "subharness-mcp"] }
  }
}
```

- **Cline CLI:** `cline mcp add subharness --yes -- npx -y subharness-mcp`, then set
  `"timeout": 600` on the entry (Cline's default is 60 seconds per call).
- **Amp:** `amp mcp add subharness -- npx -y subharness-mcp`.

The skill isn't installed this way, but the tools' descriptions explain how to use them. Also
listed in the [MCP Registry](https://registry.modelcontextprotocol.io) as
`io.github.rjstone/subharness`.

## Requirements

- Node 22.18 or later.
- [opencode](https://opencode.ai) v2 on the `PATH`.
- Keys for the providers you want, as environment variables (see "Keys and providers").
  opencode's own models (OpenCode Zen, OpenCode Go) work as usual.
- Tested on Linux; macOS and Windows are untested.

## Using it

Ask your agent in plain words, for example:

> Have a subagent on kimi k3 review `src/parser.ts` for bugs.
>
> Start two background agents, one on glm and one on deepseek, to draft tests for `lib/`, each in
> its own worktree.

The agent picks the tools; the skill tells it how. Ask it to list the models if you're not sure
what's available.

## Tools in each harness

The server presents its tools in the shape of the host's own subagent tools, so the model uses
them the way it uses its native subagents. Every shape can do the same things: choose a model, run
read-only or as an editor (in a worktree or the project directory), run in the background, wait, stop, list tasks and list models.

| Shape | Harnesses | Tools |
|---|---|---|
| `generic` | Claude Code, Kiro, Amp, anything else | `agent`, `send_message`, `wait`, `stop`, `list`, `models`, `config` |
| `gemini` | Gemini CLI | `invoke_agent`, `wait`, `stop`, `list`, `models`, `config` |
| `codex` | Codex | `spawn_agent`, `send_input`, `wait_agent`, `close_agent`, `list_agents`, `models`, `config` |
| `copilot` | Copilot CLI, VS Code | `task`, `read_agent`, `write_agent`, `list_agents`, `stop_agent`, `models`, `config` |
| `cursor` | Cursor | `Task`, `wait`, `stop`, `list`, `models`, `config` |
| `augment` | Augment Auggie | `agent`, `get-subagent-result`, `steer-subagent`, `stop`, `list`, `models`, `config` |
| `devin` | Devin | `run_subagent`, `read_subagent`, `stop`, `list`, `models`, `config` |
| `antigravity` | Antigravity | `invoke_subagent`, `send_message`, `manage_subagents`, `wait`, `models`, `config` |
| `cline` | Cline | `spawn_agent`, `wait`, `stop`, `list`, `models`, `config` |
| `grok` | Grok Build | `spawn_subagent`, `get_command_or_subagent_output`, `kill_command_or_subagent`, `models`, `config` |

The shape is detected automatically. For Devin, set `SUBHARNESS_CLIENT_TYPE=devin`; any harness can
be overridden the same way. Parameters and detection: [REFERENCE.md](REFERENCE.md#how-the-tool-shape-is-chosen).

## What subagents may do

- **Read-only (default):** read and search files inside the project and run a few read-only
  commands (`ls`, `cat`, `git log`, `git diff`, ...). The read tool refuses key files and folders
  (`.env`, `.ssh`, `.aws`, `.git/config` and others), though grep has known gaps. No web access, no
  other MCP tools.
- **Editing (`role: editor`):** the call must say `worktree`. `worktree: true` makes a git worktree on a
  new `subharness/...` branch, in `.subharness/worktrees/<id>` at the repo's root (git ignores it
  locally); `worktree: false` edits the project directory itself. Editors may `git add` and `git commit`
  (no push, rebase, reset or branch changes). Check the diff before you take it, especially files that
  run code (git hooks, `package.json` scripts, CI files).
- **The editor's shell (`shell`):** `sandbox` (the default on subharness's own server) runs commands
  inside an OS sandbox that confines writes and network; `none` gives no shell (so no commits);
  `allowlist` runs only the commands you list in `SUBHARNESS_SHELL_ALLOW`; `unsandboxed` is for servers
  you run yourself and must be allowed in `SUBHARNESS_SHELL_MODES`. The sandbox needs `bwrap` and `socat`
  on Linux and works on macOS; Windows has none. Ask your agent to run the `subharness-setup` skill to
  check the machine. Limits and details: [REFERENCE.md](REFERENCE.md#shell-modes) and
  [best effort](REFERENCE.md#best-effort).

These rules are enforced by opencode's permissions, not by the prompt. The exact rules and the
known gaps are in [REFERENCE.md](REFERENCE.md#read-only-and-editing-agents).

## Keys and providers

subharness runs its own private opencode server with its own saved keys, so it **does not see keys
you saved with your own `opencode auth login`**. Never paste a key into the chat. Pick one way:

- **A provider opencode already knows** (OpenRouter, Anthropic and so on): export its variable, for
  example `OPENROUTER_API_KEY`, in the environment that starts the harness. The private server gets a
  limited environment (basics, proxy settings and provider variables); pass others with
  `SUBHARNESS_PASS_ENV`.
- **Type a key once** in a terminal: `npx -y subharness-mcp auth login openrouter` (opencode asks for
  the key there; no restart). To copy keys you already saved in opencode:
  `npx -y subharness-mcp auth import openrouter`, or `auth import --all`. Every harness and the terminal
  use the same folders ([where things are](REFERENCE.md#where-subharness-keeps-things)), so the command
  needs no prefix unless you set `SUBHARNESS_STATE_DIR`; the `config` tool prints the exact command.
- **A custom OpenAI-compatible provider**: add it to your opencode config. Reflection's public
  endpoint as an example (a placeholder `apiKey` is only for a proxy that injects the key or a
  provider that needs none; real keys go in with `auth login` or an environment variable):

  ```json
  {
    "$schema": "https://opencode.ai/config.json",
    "providers": {
      "reflection": {
        "name": "Reflection",
        "package": "aisdk:@ai-sdk/openai-compatible",
        "env": ["REFLECTION_API_KEY"],
        "settings": { "baseURL": "https://api.reflection.ai/openai/v1" },
        "models": { "Beam-1.0-501B-A23B": { "name": "Beam 1.0" } }
      }
    }
  }
  ```

  A change to this file shows up at once; no restart.

**Not working?** Ask your agent to call the `config` tool: it names the file to edit, shows which
providers have a key and which variable is missing, and never shows a key. More in
[REFERENCE.md](REFERENCE.md#keys-and-the-environment). opencode's free models are rate-limited, and
subharness doesn't switch models for you when one is.

### Setup script

To prepare a machine or a cloud container before the harness starts, configure everything with
shell commands. subharness reads its environment and the global opencode config
(`~/.config/opencode/`); project config is ignored.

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

Keep keys out of the script and the config file: set them in your secret store or the
environment's settings. More notes (cloud sessions, proxies, model ids):
[REFERENCE.md](REFERENCE.md#setup-script-notes).

## Settings

Set these in the MCP server's environment (for Claude Code, the shell you start it from). The most
useful ones:

| Variable | Default | Meaning |
|---|---|---|
| `SUBHARNESS_MODEL` | opencode's default | default model for every agent |
| `SUBHARNESS_READ_MODEL` | none | default model for read-only runs |
| `SUBHARNESS_PREFERRED_PROVIDERS` | none | providers preferred when a loose model name matches several |
| `SUBHARNESS_MAX_TASKS` | `4` | tasks running at once; more are queued |
| `SUBHARNESS_SHELL_MODES` | `none,sandbox,allowlist` | shell modes an agent may ask for; add `unsandboxed` to allow it |
| `SUBHARNESS_SHELL_ALLOW` | none | command patterns for the `allowlist` mode (`git add *,npm test`) |
| `SUBHARNESS_PASS_ENV` | none | extra variables for the private opencode server (`MY_KEY,CORP_*`) |
| `SUBHARNESS_SERVER` | `private` | `private`, `shared` (opencode's background service) or an `http(s)://` URL |
| `SUBHARNESS_CLIENT_TYPE` | detected | force a tool shape (`generic`, `codex`, `devin`, ...) |

Timeouts, step limits, the state folder and the rest: [REFERENCE.md](REFERENCE.md#settings).

## Credits

Code and ideas adapted from
[aashahin/claude-opencode-delegate](https://github.com/aashahin/claude-opencode-delegate) (MIT)
and [PacAnimal/opencode-subagent-for-claude](https://github.com/PacAnimal/opencode-subagent-for-claude)
(MIT). Tool shape informed by
[sebstaq/opencode-subagent-mcp](https://github.com/sebstaq/opencode-subagent-mcp).

## Licence

MIT. See [LICENSE](LICENSE).
