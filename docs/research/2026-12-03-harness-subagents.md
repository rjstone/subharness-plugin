# Harness subagents and MCP: research notes

Date: 2026-12-03. Gathered by research agents from vendor docs and source (links are in the
session's reports; key sources are listed per row). [U] = unconfirmed. Re-check before relying
on a row: these products change monthly.

## Can a subagent run on a third-party model?

| Harness | Subagent tool | Other model / other provider per subagent | Background, resume, stop, list | Verdict |
|---|---|---|---|---|
| Claude Code | `Agent` (`description`, `prompt`, `subagent_type`, `model`, `run_in_background`, `isolation`, `effort`) | model yes (aliases/IDs); provider no (gateway is session-wide) | yes: `SendMessage`, `TaskStop`, `ListAgents` | **needs** |
| Gemini CLI | one `invoke_agent{agent_name, prompt}` tool for every agent (corrected 2026-12-04 from Gemini CLI 0.72.0, see `2026-12-04-harness-phase-a/gemini.md`; users still address agents as `@name`) | Gemini models only; base URL is global | blocks; no resume/list | **needs** |
| Cursor (Grok Build) | Task (`.cursor/agents/*.md`) | hosted set + BYOK keys; no custom base URL | `is_background`, resume by id | **needs** |
| Antigravity | `invoke_subagent` | `inherit`/`flash`/`pro` only | always async, re-wake, kill | **needs** |
| Kiro | `subagent` | Kiro catalog only | workflows only [U] | **needs** |
| Augment Auggie | agents (`.augment/agents`) | Augment list only | `run_in_background` | **needs** |
| Devin CLI | `run_subagent`, `read_subagent` | Cognition list only | bg, resume, cancel | **needs** |
| Cline | `spawn_agent{systemPrompt, task}` | no model param; subagents get no MCP tools | blocks; teams have async runs | **needs** (main agent only) |
| Amp | Task (same model) | custom plugin agents can set a model | steer; no list/stop [U] | partial (plugin) |
| Pi | none in core (example extension) | example: per-agent `--model` | n/a | **needs**, via a Pi extension (no MCP in core [U]) |
| Codex CLI | `spawn_agent` family (v1/v2) | model yes; provider inherited from parent | `wait_agent`, `followup_task`, `list_agents`, `close_agent` | partial |
| Copilot CLI / VS Code | `task` (`mode: "background"`), `read_agent`, `write_agent`, `list_agents` | BYOK `providers.json`; per-subagent BYOK [U] | yes | partial |
| Junie CLI | auto-delegated subagents | provider is session-wide BYOK | [U] | partial |
| Factory Droid | Task (`subagent_type`, `description`, `prompt`, `resume`) | BYOK custom base URLs per droid | `TaskOutput`, `TaskStop`, resume | native |
| Hermes | `delegate_task` (`action: list/steer/stop/continue`) | `delegation.provider`, `base_url` | yes | native |
| Kimi Code | `Agent` (`model`, `resume`, `run_in_background`, `timeout`) | model alias maps to any provider | `TaskList`, `TaskOutput`, `TaskStop` | native |
| Qwen Code | `Agent` (`model`, `run_in_background`, `isolation`, `working_dir`) | `openai:gpt-4o` style | `list_agents`, `send_message` | native |
| Kilo Code | `task` (`model`, `provider`, `variant`, `background`, `task_id`) | yes | background behind a flag | native |
| opencode | `task` | yes | yes | native (the sub-harness) |
| Roo Code | `new_task` | - | - | shut down; skip |

## MCP behaviour that matters to the server

| Harness | Default tool-call timeout | Progress keeps a call alive | Sends roots |
|---|---|---|---|
| Claude Code | stdio idle 30 min (`CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT`); per-server `timeout` is a hard wall | yes (extends idle window) | partial |
| Gemini CLI | 600 s | no: progress is only displayed (2026-12-04, `2026-12-04-harness-phase-a/gemini.md`) | yes |
| Codex | 300 s (`tool_timeout_sec`) | logged only | not found |
| Copilot CLI | 180 s; cancelled at 10x with progress | yes | [U] |
| Antigravity | 180 s (`timeoutSeconds`, -1 off) | [U] | [U] |
| Kiro | 120 s request | [U] | [U] |
| Qwen | 10 min | [U] | [U] |
| Kimi | 60 s (`tool_call_timeout_ms`) | [U] | [U] |
| Cline | 60 s (1-3600) | [U] | [U] |
| Junie | 60 s | [U] | [U] |
| Kilo | per server | yes (`resetTimeoutOnProgress`) | yes |
| Cursor | [U] | [U] | yes |

Design consequences: send progress notifications during foreground calls; make the
foreground-to-background switch configurable with a short default for unknown hosts; never
depend on roots.

## Suggested order to enable harnesses after Claude Code

1. **Gemini CLI**: needs it, sends roots, 600 s timeout, progress-aware.
2. **Cursor** and **Antigravity**: need it, large user bases, stdio MCP from plugins.
3. **Codex** and **Copilot CLI / VS Code**: partial today, but provider-per-subagent and free
   opencode models are still gaps; rich MCP support.
4. **Kiro, Augment, Devin, Cline, Amp**: need it, smaller or with constraints (Cline: main
   agent only; Amp: plugin form; Devin: background tools must be pre-approved).
5. **Pi**: needs a Pi extension wrapper rather than MCP.
6. Native harnesses (Qwen, Kilo, Kimi, Hermes, Factory Droid, Junie, opencode): only for free
   opencode models or a shared config; lowest priority.
