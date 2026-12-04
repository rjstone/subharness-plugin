# SDD ledger — plan: docs/superpowers/plans/2026-12-04-native-tool-shapes.md
Spec: docs/superpowers/specs/2026-12-04-native-tool-shapes-design.md. Branch: main (repo AGENTS.md: commit straight to main; maintainer approved subagent-driven, "go"). Task 1 runs in ~/harness-plugin-template (main).

## Pre-flight scan
| Pair / task | Produces vs consumes | Finding |
|---|---|---|
| T1 -> T9 | `{client}`, `targets` in servers.json | consistent |
| T2 -> T3..T8 | Ops, OpResult, report(rec,idLabel,waitHint), tool(), SHAPES, ShapeId | consistent; T3 falls back to generic until shapes exist |
| T3 -> T5 | T3 test (a) needs codex shape | plan handles via chosenShape(server) helper; consistent |
| T4 -> T5..T8 | mapAgentType, registerCompanions | consistent |
| T8 -> T9 | antigravity tool names (invoke_subagent, send_message, manage_subagents, wait, models) vs eager list | match |
| T2 self | "tools.test.ts unchanged" vs adding "opencode" to descriptions | ok unless tools.test asserts description text; implementer adjusts description only, not tests |
| T4 self | Cline "reader only, no isolation" vs Global Constraint "every shape keeps all abilities" | CONFLICT |
| T1, T3, T5-T9 self | tests vs code | consistent |

Ruling: Cline spawn_agent gets `isolation?: "worktree"` (editor in a worktree) like the other shapes — Global Constraint and spec ("every shape keeps subharness's abilities") outrank the task text; Cline's own subagents lacking MCP is irrelevant, the main agent calls our tool — cost: one more optional parameter.
Task 1: implementer DONE (bca0679, template repo), agent a8000081ddc5c057e
Task 1: review Approved with Minor. ⚠️ push verified (origin/main = bca0679). Minor (deferred): {client} not in command-token regex; targets.<t>.env placeholders not filtered (undocumented); error wording for {client}; edge-case tests (mixed placeholders, http targets, non-object targets, loose /targets/ regex); deepMerge hasOwn/__proto__.
Task 1: complete (commits 1b0a4c3..bca0679 in harness-plugin-template, review clean)
Task 2: dispatched (base f3e851a, implementer opus, agent a292cbcd4f085ae5e)
Task 2: implementer DONE_WITH_CONCERNS (7584d3e)
Ruling: tool() handler returns string | ToolResult and shapes use failed(r) for agent/send-type tools — a failed foreground run must keep isError (tested) — cost: later shapes must remember failed(r).
Task 2: review Approved with Minor; ⚠️ bundle check + push verified by controller. Minor (deferred): blank-line nits in ops.ts; SHAPES cast hides missing ids until filled; no shapes-level failed() test.
Task 2: complete (commits f3e851a..7584d3e, review clean)
Task 3: dispatched (base 7584d3e, implementer opus, agent aacaac9613478f613)
Task 3: implementer DONE (86d09c4); SDK handler patching noted for review
Task 3: review Approved with Minor (opus). ⚠️ spec-level: env markers inherited by child shells (CLAUDECODE, GEMINI_CLI, likely CLINE_CONNECTOR_CLI_LAUNCH) would give e.g. Codex-launched-from-Claude the wrong shape.
Ruling: env markers reduced to COPILOT_PLUGIN_ROOT (plugin-scoped, set for plugin MCP servers); CLAUDECODE, GEMINI_CLI, CLINE_CONNECTOR_CLI_LAUNCH dropped — inherited by shells; Claude/Gemini/Cline are covered by default/explicit {client}/exact clientInfo — cost: manual Cline installs rely on clientInfo only.
Task 3: fix round 1/5 dispatched (markers ruling + warn on bare --client-type)
Task 3: fix round 1/5 (450a248) re-review: both ADDRESSED; Minor: no test for `--client-type=`; plan text lines 109/114 still list old markers (plan is historical; spec is authority).
Task 3: complete (commits 7584d3e..450a248, review clean)
Task 4: dispatched (base 450a248, implementer sonnet, agent a94a1f19e579bfdc9)
Task 4: implementer DONE (10c0206); noted: tests written after code (RED shown by revert); Cline isolation no e2e test
Task 4: review Approved with Minor. Minor deferred: Gemini "Result:" carries r.text (may include symlink warning/status header); companion call-through untested.
Ruling: close Minor 1 now (editor/worktree path untested through Gemini and Cline) with a tests-only follow-up — wrong reader/editor mapping is the highest-cost failure in this plan — cost: one extra short round.
Task 4: fix round 1 (tests only) dispatched
Task 4: fix round 1 (b284a70, tests only) verified by controller: diff touches mcp/test/shapes.test.ts only; shapes tests pass.
Task 4: complete (commits 450a248..b284a70, review clean)
Task 5: dispatched (base b284a70, implementer sonnet, agent a2448384110c14382)
Task 5: implementer DONE (c701daa); concern: wait_agent drops ops.wait adoption/orphan notes
Task 5: review Changes required — Important: wait_agent drops ops.wait adoption/orphan notes (misleading adopted-session result; lost resume hint).
Ruling: OpResult gains `notes: Record<string, string>` (task id -> neutral note, e.g. "...a follow-up message resumes it"); ops.wait fills it; generic r.text unchanged; shapes print notes beside each id in their own words — later read/wait tools (copilot, augment, devin, antigravity) reuse it — cost: one OpResult field.
Ruling: native params a shape doesn't declare (Codex fork_context, reasoning_effort) are not offered in the schema, so the SDK drops them; refusing undeclared keys deferred to final review — a model following the schema never sends them — cost: a model that sends them anyway gets no error.
Task 5: fix round 1/5 dispatched
Task 5: fix round 1/5 (cd3d43c) re-review: all 4 ADDRESSED; nit: codex depends on exact phrase "A follow-up message resumes it." in ops.ts.
Task 5: complete (commits b284a70..cd3d43c, review clean)
Ruling: Task 6 adds `resumeNote(note: string, tool: string): string` to shapes/common.ts (rewrites the neutral phrase to "<tool> resumes it") and switches codex.ts to it — later read tools reuse one place — cost: small refactor in T6.
Task 6: dispatched (base cd3d43c, implementer sonnet, agent ae5abab256ca9b44f)
Task 6: implementer DONE (ecc50e8); concerns: list_agents filters ops.list text lines
Task 6: review Approved with Minor, but Important flagged: list_agents filters ops.list text (shows task_id: labels, fragile substring filter).
Ruling: fix now — add `taskLines(records, idLabel)` to shapes/common.ts (same fields as ops.list lines, label configurable); list_agents filters r.records by status and formats with it; stop_agent output uses agent_id label too — later shapes' list tools reuse it — cost: one helper.
Task 6: fix round 1/5 dispatched
Task 6: fix round 1/5 (b2ffc1f) re-review: taskLines ADDRESSED; stop_agent relabel PARTIAL (first-occurrence string replace can hit a quoted status line in the result); hidden-description test weak; no include_completed:true test.
Ruling: ops.stop(a, idLabel = "task_id") formats its report with the label; no string replace in shapes — cost: one optional param. Core error texts ("unknown task id", "Task X is not running") stay generic — they name the id, not a shape's parameter — cost: slight wording mismatch in Copilot.
Task 6: fix round 2/5 dispatched
Task 6: fix round 2/5 (9f31128) re-review: both ADDRESSED; Minor: label test covers only the not-running stop path.
Task 6: complete (commits cd3d43c..9f31128, review clean)
Task 7: dispatched (base 9f31128, implementer sonnet, agent a000102f65f213aaf)
Ruling: resume + isolation/different agent type is refused ("resume continues the existing task; its agent and worktree can't change") — spec: features that can't be honoured are refused — cost: none.
Task 7: implementer DONE (8e3a223); checkResume accepts reader-like type on any task (Augment requires subagent_type)
Task 7: review Changes required — Important: `model` with `resume` silently ignored in Cursor/Augment/Devin.
Ruling: refuse model on resume ("resume keeps the task's model; model can't change") and refuse an editor type when the resumed id is unknown to the registry — spec: never silently ignore — cost: none.
Task 7: fix round 1/5 dispatched
Task 7: fix round 1/5 (b9bda76) re-review: all 3 ADDRESSED; nit: model "" also refused.
Task 7: complete (commits 9f31128..b9bda76, review clean)
Task 8: dispatched (base b9bda76, implementer sonnet, agent ab5b241251d43a5ab)
Task 8: implementer DONE (daefc6d); kill_all matches ops.stop error text for other-window tasks; 'self' added to READER_TYPES
Task 8: review Approved with Minor + Important: kill_all matches ops.stop error text to skip other-window tasks.
Ruling: fix now — Ops gains `ownedHere(rec: TaskRecord): boolean` (wraps registry.ownedByOtherLive), kill_all filters with it, regex removed, unexpected errors propagate; "self" mapped only in antigravity.ts (shared READER_TYPES unchanged); send_message wake text mentions the conversation id — cost: one Ops method.
Task 8: fix round 1/5 dispatched
Task 8: fix round 1/5 (74fd0ec) re-review: all 3 ADDRESSED; Minor (deferred): kill_all skip test can't prove ops.stop isn't called for another window's task (needs a spy).
Task 8: complete (commits b9bda76..74fd0ec, review clean)
Task 9: dispatched (base 74fd0ec, implementer opus, agent a8bc2c2334e20ee9b)
Task 9: implementer DONE (5bfed8a, ce8fd2e, d696630); live check Gemini PASS, Codex PASS
Task 9: review Approved with Minor; Important (docs): README shape table needs Cursor/Devin SUBHARNESS_CLIENT_TYPE note. Fix round 1/5 dispatched (docs only, with Augment/Kiro wording Minors).
Task 9: fix round 1 (4bb4a62, README only) done; controller accepts without re-review (docs-only, matches the three requested lines). Task 9: complete (commits 74fd0ec..4bb4a62)
Copilot logged-in probe: BLOCKED by session GitHub proxy (api.github.com/user 403: sessions bound to configured repositories); token removed from run dir.
Final review: dispatched (f3e851a..4bb4a62, opus, agent ac07c61883452fedc)
Final review: With fixes — Important: (1) symlink warning dropped in codex/copilot/augment/devin/antigravity; (2) undeclared native params (Cursor attachments, Codex fork_context/reasoning_effort) silently stripped; (3) codex wait_agent single failed target returns generic text + isError. Minors 4-12.
Ruling: reverse the Task 5 deferral — declare known native-only params and refuse them with a ToolError naming them; input objects strict so other unknown keys error — models send native params from training; spec names Cursor attachments — cost: a model sending an unknown key gets an error instead of silent success.
Ruling: one fix wave for Important 1-3 + Minors 4-8, 10-12; Minor 9 (hermes-mcp-client ambiguity) to TODO — cost: a larger wave.
Final fix wave: dispatched (base 4bb4a62, opus)
Copilot live check (controller, BYOK via OpenRouter, no GitHub login): PASS — clientInfo copilot-cli 1.0.120; shape copilot via COPILOT_PLUGIN_ROOT; tools subharness-<tool>. Forwarded to fix wave (clientInfo mapping + docs).
Final fix wave: DONE (2473213, e69e229, cfde5c1, b9ce6b5); 209 pass.
Ruling: refuseNative lets false/null/[] through (e.g. fork_context:false) — those request what subharness does anyway — cost: none.
Final re-review (4bb4a62..b9ce6b5, opus): all 12 findings + 2 additions fixed; 4 Minor residuals. Fixed 1 (strict Subagents entries), 3 (install hint via errorText), 4 (stderr log), 2 (comment) in the follow-up commit. Parked: resume/send paths never compute the symlink warning (pre-existing); Copilot mode:"background" wording "Moved to the background" (pre-existing). Final review: complete.
Ruling: grok keeps the native 30-char name get_command_or_subagent_output; still <= 48 with any prefix (the maintainer's controller, 2026-12-04).
