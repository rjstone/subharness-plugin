# subharness

Run Claude Code subagents on opencode models. subharness is a Claude Code plugin whose Node MCP
server starts subagent sessions on any model that opencode can reach, so a task can go to a
cheaper or different model while Claude stays the orchestrator. Subagents are read-only by
default; editing happens in a separate git worktree that you review and merge yourself.

## Install (Claude Code)

```
/plugin marketplace add rjstone/subharness-plugin
/plugin install subharness@subharness
```

The plugin adds the MCP server `subharness` (tools appear as `mcp__plugin_subharness_subharness__agent`
and so on) and the skill `subharness:subharness`, which tells the model when and how to use them.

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
| `wait` | `task_id` (one or a list), `timeout_seconds` | Returns the reports of finished tasks; a task still running shows `running`, so call `wait` again. |
| `stop` | `task_id` | Interrupts a task and returns what it produced so far. |
| `list` | none | Tasks (newest first) with status and worktree path, and the agent types `agent` accepts. |
| `models` | `filter` | Models opencode can use, as `provider/model` ids; free ones are marked. |

`model` takes a `provider/model[#variant]` id or loose words (`"kimi k3"`). Tasks are kept for 7
days; worktrees are never deleted automatically.

## Read-only and editing agents

- **Read-only (default, `subharness-reader`).** opencode's permission rules, not the prompt,
  enforce it: no edit or write tool, no web fetch or search, no sub-subagents. The shell runs
  only `ls`, `cat`, `head`, `wc`, `pwd`, `git status`, `git log`, `git diff` and `git show`, with
  plain arguments: quotes, `\`, `$`, `=`, `~`, braces, brackets, redirects, pipes and command
  chaining are refused, and so are git options that write files or run programs (`--output`,
  `--ext-diff`, `--textconv`, `-c`, `-C`, `--no-index`, pager options and a few more; their long
  prefixes, so for example `git log --oneline` and `git status --short` are refused too, use
  `-s`). Searching uses opencode's glob and grep tools.
- **Editing (`isolation: "worktree"`, default type `subharness-editor`).** subharness creates a
  git worktree from the project's HEAD on a new `subharness/...` branch, in the plugin's data
  folder, and runs the agent there. The report lists the changed files; changes are left
  uncommitted for you to review and merge. Every agent run with isolation (also opencode's
  `build` or `general`) is confined by session rules: no path outside the worktree, no edit of
  `.git` or of opencode project config (`.opencode/`, `opencode.json(c)`) in any case spelling,
  no `execute` tool and no web. Only `subharness-reader` may run without isolation.
- **Editing agents have no shell by default**, so they cannot run builds, tests or linters.
  `SUBHARNESS_EDITOR_SHELL=true` gives them a shell that is **not sandboxed**: opencode does not
  check paths inside shell arguments, so a command can read or write anywhere your user can.
  Turn it on only for models and prompts you trust.
- Isolation is refused for a repository that tracks a symlink pointing outside the repo (an
  absolute target, a `..` segment, or a link that resolves outside).
- Not a git repository: editing is refused; read-only works anywhere.

## Server modes

`SUBHARNESS_SERVER` chooses the opencode server:

- `private` (default): subharness starts its own `opencode serve` on a free local port, at low
  priority, and stops it when the MCP server exits. It keeps its own data, state and cache under
  the plugin data folder, and uses your opencode config (providers, models, MCP servers) from
  your global config folder. In this mode subharness injects its two agents, turns off opencode
  formatters and LSP servers, and ignores project config (`.opencode/` folders and
  `opencode.json` in the project), because a project plugin would run inside the server.
  Private servers that share one plugin data folder (several Claude Code sessions) share one
  opencode database; that works, but they see each other's sessions.
- `shared`: use opencode's shared background service.
- an `http(s)://` URL: an opencode server elsewhere.

In `shared` and URL modes subharness cannot add its agents or enforce the read-only rules, so
`subharness-reader` and `subharness-editor` are refused there unless you define agents with those
names in your own opencode config. The other agent types run with that server's own permissions
and config (formatters, LSP and project plugins included).

### Keys

Keys saved with `opencode auth login` live in opencode's database under its data folder. The
private server has its own data folder, so it **does not see those keys**. Give providers their
keys through environment variables (the ones opencode reads, for example `OPENROUTER_API_KEY`) or
in your opencode config as `"apiKey": "{env:MY_KEY}"`. opencode's own models need no key.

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
| `SUBHARNESS_PREFERRED_PROVIDERS` | none | comma-separated providers preferred when a loose model name matches several |
| `SUBHARNESS_FOREGROUND_SECONDS` | `45` | foreground calls move to the background after this; also `wait`'s limit |
| `SUBHARNESS_IDLE_TIMEOUT` | `900` | stop a run with no events for this many seconds (0 = off) |
| `SUBHARNESS_TIMEOUT` | `0` | hard limit on a run's seconds (0 = off) |
| `SUBHARNESS_LOOP_COMPACTIONS` | `2` | editing: context compactions without an edit before a nudge |
| `SUBHARNESS_STALL_STEPS` | `40` | editing: steps without an edit before a nudge |
| `SUBHARNESS_READ_STEPS` | `30` | read-only: steps before it is told to answer |
| `SUBHARNESS_MAX_NUDGES` | `4` | nudges before the run is stopped |
| `SUBHARNESS_MAX_TASKS` | `4` | tasks running at once; more are queued |
| `SUBHARNESS_LOW_PRIORITY` | `true` | run the private server at low CPU priority |
| `SUBHARNESS_EDITOR_SHELL` | `false` | give editing agents a shell (not sandboxed, see above) |
| `SUBHARNESS_MAX_OUTPUT` | `40000` | characters of a report returned (0 = no cap) |
| `SUBHARNESS_STATE_DIR` | plugin data folder | registry, worktrees and the private server's state |

When the MCP server exits, running tasks are marked `interrupted`; `send_message` resumes one.

## Credits

Code and ideas adapted from
[aashahin/claude-opencode-delegate](https://github.com/aashahin/claude-opencode-delegate) (MIT)
and [PacAnimal/opencode-subagent-for-claude](https://github.com/PacAnimal/opencode-subagent-for-claude)
(MIT). Tool shape informed by
[sebstaq/opencode-subagent-mcp](https://github.com/sebstaq/opencode-subagent-mcp).

## Licence

MIT. See [LICENSE](LICENSE).
