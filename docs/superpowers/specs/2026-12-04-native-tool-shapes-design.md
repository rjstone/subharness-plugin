# Native-shaped tools per harness: design

Date: 2026-12-04. Status: approved in conversation with the maintainer (decisions quoted below).
Research: `docs/research/2026-12-04-harness-phase-a/` (one report per harness).

## Goal

The subharness MCP server shows its tools in the shape of the host harness's own subagent tools
(tool names, parameter names, descriptions, result wording), so the host model uses them the way
it already uses its native subagents. Behaviour stays the same everywhere: the same core runs
reader and editor tasks on opencode models. Harnesses that passed the Phase A install test are
switched on in the generator.

## Decisions (the maintainer, 2026-12-04)

- Order of work per harness: turn on its generator output, install-test it (diagnostic logs are
  enough without a subscription), then add its native shape and detection.
- Pi is out of scope; harnesses with capable native subagents are deferred indefinitely.
- `{data}` has no Gemini equivalent: the generator leaves such env entries out and the server
  falls back to its own state folder (template `1b0a4c3`).
- Cline and Amp: documented manual MCP setup now; real plugin forms later (TODO).
- Detection, most reliable first: "the most reliable one is us just setting it ourselves since we
  know what plugin type we're creating"; then environment markers; `clientInfo` last ("could
  change ... without warning").

## Shapes

A shape is a set of tool registrations that translate native-looking arguments into the core
operations and format the core's task records the native way. Every shape keeps subharness's own
abilities (choosing a model, read-only vs worktree editing, background runs, wait, stop, list,
models) even where the native tool lacks them: a native parameter is used where one means the
same thing, and subharness's extras are added in the harness's naming style. Every description
says the subagent runs on an opencode model, so the model can tell it from the native tool.

| Shape | Used by | Tools (parameters, extras in *italics*) |
|---|---|---|
| `generic` | Claude Code, Kiro, Amp, unknown | today's `agent`, `send_message`, `wait`, `stop`, `list`, `models` (already Claude-shaped) |
| `gemini` | Gemini CLI | `invoke_agent{agent_name, prompt, *model, isolation, run_in_background*}` + `wait`, `stop`, `list`, `models` |
| `codex` | Codex | `spawn_agent{message, agent_type, model}` (always background, returns `agent_id`), `send_input{target, message}`, `wait_agent{targets, timeout_ms}`, `close_agent{target}`, `list_agents{}`, `models` |
| `copilot` | Copilot CLI, VS Code | `task{description, prompt, agent_type, model, mode: sync\|background}`, `read_agent{agent_id, wait, timeout}`, `write_agent{agent_id, message}`, `list_agents{include_completed}`, `stop_agent{agent_id}`, `models` |
| `cursor` | Cursor | `Task{description, prompt, subagent_type, model, resume, run_in_background}` + `wait`, `stop`, `list`, `models` |
| `augment` | Augment Auggie | `agent{prompt, description, subagent_type, model, run_in_background, resume, isolation}`, `get-subagent-result{agent_id, wait, timeout}`, `steer-subagent{agent_id, message}`, `stop`, `list`, `models` |
| `devin` | Devin | `run_subagent{title, prompt, profile, is_background, resume, *model*}`, `read_subagent{agent_id, block, timeout}`, `stop`, `list`, `models` |
| `antigravity` | Antigravity | `invoke_subagent{Subagents: [{TypeName, Role, Prompt, Workspace: inherit\|branch, *Model*}]}`, `send_message{Recipient, Message}`, `manage_subagents{Action: list\|kill, ConversationIds}`, `wait`, `models` |
| `cline` | Cline | `spawn_agent{systemPrompt, task, *model, run_in_background*}` + `wait`, `stop`, `list`, `models` |

Agent types map onto subharness's two agents: read-only names (`explore`, `subagent_explore`,
`research`, `codebase_investigator`, Antigravity `Workspace: "inherit"`) run
`subharness-reader`; editing (`isolation: "worktree"`, Antigravity `Workspace: "branch"`, a type
`subharness-editor`) runs `subharness-editor` in a worktree. Any other type is refused with the
same message as today. Native features subharness can't honour (Antigravity `Workspace:
"share"`, Cursor attachments) are refused, not ignored.

Codex strips descriptions from schemas over 5000 bytes, Gemini and VS Code cap tool names at 64
characters including `mcp_<server>_`: every shape's tool schema stays under 5000 bytes and every
tool name under 30 characters, with one exception: Grok Build's native `get_command_or_subagent_output`
is 30 characters and the grok shape keeps it. The 29 limit keeps prefixed names under the 64-character
cap (VS Code prefix up to 18 characters, 48 in total; Gemini `mcp_subharness_` 45, Cline 42, Augment 41,
Grok `subharness__` 42), so 30 still fits with any prefix (at most 48).

## Detection

1. `--client-type <shape-or-harness>` on the command line, else `SUBHARNESS_CLIENT_TYPE`. The
   generator writes it into harness-specific MCP files through a `{client}` placeholder; files
   several harnesses read (`.mcp.json`, `mcp.json`) leave it out.
2. Environment marker: `COPILOT_PLUGIN_ROOT` -> copilot (set only for a plugin's MCP servers).
   Session-wide markers (`CLAUDECODE`, `GEMINI_CLI`, `CLINE_CONNECTOR_CLI_LAUNCH`) are not used:
   every shell the harness starts inherits them, so another harness run from that shell (Codex
   from Claude Code's terminal) would get the wrong shape; 1, 3 and 4 cover those harnesses.
3. `clientInfo.name`, exact match, read when the client's `initialized` notification arrives:
   `claude-code` -> generic, `gemini-cli-mcp-client` -> gemini, `codex-mcp-client` -> codex,
   `copilot-cli` -> copilot (Copilot CLI 1.0.120, seen live),
   `hermes-mcp-client` -> augment, `@cline/core` -> cline, `Visual Studio Code`,
   `Visual Studio Code - Insiders`, `Code - OSS` -> copilot.
4. Otherwise `generic`.

When 1 or 2 decides, tools are registered before the connection; otherwise they are registered
when `initialized` arrives (clients send `tools/list` after it), or on an earlier tools request,
from the `clientInfo` that `initialize` brought. `clientInfo` picks only the
shape, never permissions. The chosen shape and its source go to stderr once.

## Generator (template)

- `{client}`: replaced per output with the harness's client type where the file belongs to one
  harness (Gemini `gemini`, Antigravity `antigravity`); env entries using it are left out
  elsewhere, as `{data}` entries are for Gemini.
- Per-output server extras: a server may carry `targets: {antigravity: {...}, gemini: {...}}`,
  deep-merged into that output's server entry only (Antigravity `tools.<name>.eager`,
  `timeoutSeconds`). `targets` never reaches other outputs.

## Enabling

Switch on `agentPlugins` (Codex, Copilot, VS Code, Kiro), `gemini`, `antigravity` and `cursor`;
`claude` stays on (also read by Augment, Devin, Droid). The README gets one install line per
harness, marked tested (install passed), untested-runtime (needs an account) or manual (Cline,
Amp). The skill stops naming tools and refers to "the subharness tools (their names follow your
harness's own subagent tools)".
