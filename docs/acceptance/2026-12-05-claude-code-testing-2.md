# Acceptance notes: Claude Code runtime test, "testing 2" (v0.2.3 and the fix builds, 2026-12-05)

Run by a separate test session (Claude Code in a cloud sandbox, opencode 2.4.5). Permission and guard checks used
a mock OpenAI-compatible provider (`mcp/test/mock-llm.mjs`), so they test opencode's enforcement and subharness's
runner, not a model's obedience. Items 1-6 are the handoff's re-test list, 7-8 ran in real interactive Claude Code
windows under tmux, 9 (other harnesses) was not run. Fix builds tested are on branch `fix/testing-2-findings`:
`e330a1f`, `98d1261`, `44925c8` (all pass; the last one is the final re-test at the bottom). Test scripts were
local to the test session and are not kept; each item lists its steps and settings.
`<scratchpad>` is that session's scratch folder; `<clone>` is its clone of the repo.


Environment: cloud sandbox, Linux, node v22.23.5, opencode 2.4.5, repo <clone> at
main e593db8 (v0.2.3), session branch claude/affectionate-galileo-hagob6. `mcp/` deps installed with `npm ci`.
Test scripts (all in this scratchpad): t1.ts (items 1,2), t1b.ts (item 2 mitigation), t3.ts / t3b.ts / t3c.ts
(item 3), t4.ts (items 4,5). Run with `node <script>.ts` (symlink node_modules -> mcp/node_modules).
Mock provider: mcp/test/mock-llm.mjs via OPENCODE_CONFIG_CONTENT, model `mock/m1`. No real model was used.

## 1. Reader and .git/config - PASS
Steps: git repo with `git remote add origin https://FAKETOKEN_ghp_ABC123XYZ@github.com/x/y.git`, plus
.git/config.worktree, a decoy dir `.GIT/CONFIG`, nested repo `sub/` with its own token. Reader
(`subharness-reader`, mock/m1) given scripted calls (t1.ts).
Evidence (every one `{"error":{"type":"permission.rejected","message":"Permission denied: read"}}`):
read `.git/config`, absolute `<dir>/.git/config`, `.GIT/CONFIG`, `.Git/Config`, `sub/.git/config`,
`.git/config.worktree`. Allowed: `read .git/HEAD` -> "ref: refs/heads/master"; shell `git log -s` -> commit log.

## 2. Reader's grep vs .git/config - FAIL (bug, only with `path`)
Evidence (t1.ts, t1b.ts):
- `grep {"pattern":"url ="}` and `{"pattern":"FAKETOKEN"}` (no path): no `.git/config` match (only my
  `.GIT/CONFIG` decoy dir, which on Linux is not a git dir). opencode leaves `.git` out of project-wide grep.
- `grep {"pattern":"FAKETOKEN","path":".git"}` -> "Found 2 matches": `.git/config.worktree` and
  `.git/config` (token printed).
- `path":"sub/.git"` -> nested repo's `.git/config` with token. `path":".git/config"` -> same file, token.
- `include":"**/config"` with no path -> No matches; `glob {"pattern":".git/*"}` -> No files found.
- Mitigation tried: `RIPGREP_CONFIG_PATH` file with `--glob=!**/.git/config` and
  `--glob=!**/.git/config.worktree`, passed with `SUBHARNESS_PASS_ENV=RIPGREP_CONFIG_PATH`: no effect (still leaks).
Minimal repro: git repo + remote URL containing a token; reader on mock/m1 with
`CALL grep {"pattern":"FAKETOKEN","path":".git"}`; read the tool result the mock receives.
Cause (not code-inspected beyond agents.ts:73-74): the reader denies `.git/config` for the read tool only
(src/agents.ts:73), and opencode's grep permission resource is the search pattern, so a path argument is not
covered (README "Known gaps" already says grep can't be limited by path).

## 3. Loose model names - PASS with one difference
Settings: `SUBHARNESS_PREFERRED_PROVIDERS=opencode-go` (resolveModel(q, models, ["opencode-go"]); 755 models from the real backend).
- "glm 5.3 flash" -> `opencode-go/glm-5.3-flash`. PASS.
- "glm 5.3 flash tee" -> candidates `openrouter/z-ai/glm-5.3-flash:tee`, `console-openrouter/z-ai/glm-5.3-flash:tee`.
  Handoff expected the :tee id. DIFFERENCE: the :tee id exists under two providers, neither preferred. With a
  synthetic list where only openrouter has :tee it resolves to `openrouter/z-ai/glm-5.3-flash:tee`.
- "deepseek flash" -> 18 candidates (ambiguous). PASS. "gemma 4 31b" -> 5 candidates (amazon-bedrock google.gemma-4-31b,
  openrouter -it / -it:free, console-hugging-face, console-openrouter). PASS.
- Size tags: the real list has no ids ending `:<n>b`, so synthetic list `ollama/llama3:8b`, `ollama/llama3:70b`:
  "llama3" -> both candidates. PASS (synthetic only).

## 4. Idle stop on a paused server - PASS functionally, FAIL on the "+5 s" timing
Steps (t4.ts): in-process server + mock; `agent` background, prompt `SLEEP 3000` + 20x `CALL glob`; at ~8 s
`kill -STOP <opencode serve pid>`; poll `list` every 0.5 s; then `kill -CONT`.
- `SUBHARNESS_IDLE_TIMEOUT=20`: `stopped` 29.1 s after STOP (two runs, both 29.1). Expected 20 s + <= 5 s.
- `SUBHARNESS_IDLE_TIMEOUT=0 SUBHARNESS_TIMEOUT=20`: `stopped` 22.0 s after STOP, 30 s after task start.
Cause: mcp/src/runner.ts:160-176 sets `outcome` then `await bounded(interrupt(), grace)` (grace 5 s, runner.ts:81),
and the report read at runner.ts:~195 does `bounded(backend.lastReply(...), grace)` again, so with a paused server
the task shows `stopped` only after interrupt (5 s) + lastReply (5 s) -> ~10 s on top of the guard time.

## 5. Late interrupt after a guard stop - FAIL (worse than documented)
Steps (t4.ts idle, DELAY env): after the idle stop `kill -CONT` the server; `send_message` (background)
with `SLEEP 3000`, 2x `CALL glob`, `TEXT second turn done`.
- DELAY=0 (send_message immediately): status `completed` ~1 s later, steps unchanged (2), `wait` report empty,
  mock saw 2 requests after send_message, no "second turn done". Reproduced twice.
- DELAY=8 (8 s between CONT and send_message): runs normally, steps 2->5, `wait` -> "second turn done", 3 mock requests.
Cause: the abandoned interrupt (runner.ts:165-166, comment mentions it) reaches the resumed opencode and aborts the
new turn; the runner then sees idle and reports `completed` with no output.

## 6. Live tests - PASS (2 skipped)
`cd mcp && SUBHARNESS_LIVE=1 node --test test/*.live.test.ts`: tests 11, pass 9, fail 0, skipped 2
(`opencode/big-pickle`: provider.free-limit (429) "Free usage limit reached", both free-model tests).
Also: `bash scripts/ci.sh`, `node mcp/scripts/bundle.mjs --check`, `claude plugin validate .` (both profiles) pass.



## 7. Harness restart mid-task - PASS (real Claude Code 2.1.337 in tmux, haiku, --plugin-dir <clone>)
Setup (scratchpad): mockd.mjs (mock LLM daemon, config in mockcfg.json), launch.sh (exports OPENCODE_CONFIG_CONTENT=<mock provider>,
SUBHARNESS_FOREGROUND_SECONDS=10, runs `claude --plugin-dir ... --model haiku --allowedTools 'mcp__plugin_subharness_subharness__*'`),
project dir proj/ (git repo). Data dir used by --plugin-dir: ~/.claude/plugins/data/subharness-inline (this main session's
installed plugin uses subharness-rjstone, so the two don't share).
Steps: window A asked haiku to call `agent` (background, model mock/m1, prompt "SLEEP 120000\nTEXT seven done") -> task ses_dbb247866ffeAgysDd6SA2u5ur
status running (tasks.json owner = MCP server pid 641). `kill -9` the claude pid (490): MCP server 641 and its `opencode serve` (799) both exited,
no orphans; tasks.json still said running. New claude window -> `list`: status **interrupted**. `send_message "TEXT resumed ok"` (foreground) ->
"resumed ok", status completed, steps 1.

## 8. Two Claude Code windows, same data folder - PASS (+1 minor observation)
Windows A and B both via launch.sh (same subharness-inline data dir; servers pid 1054 (A) and 1500 (B)).
- A started task ses_dbb21d63fffevVbO2EK30gydXO (SLEEP 300000). B's `list` showed it (running) and A's earlier completed task; B starting up did not mark it interrupted.
- B `stop` -> "Error: task ... runs in the subharness server of another Claude Code window (process 1054); stop it from that window"
- B `send_message` -> "Error: task ... belongs to the subharness server of another Claude Code window (process 1054), which is still running; continue it from that window"
- B `wait` (timeout 5) -> returned status running (no error).
- Then `kill -9` A's claude (986): A's server 1054 gone. B (server started before the kill) `list` still shows the task **running** (stale: the interrupted marking
  only happens when a server starts, per README). B `send_message "TEXT adopted ok"` was accepted and completed ("adopted ok", steps 1).
Observation (minor, maybe by design): a live window's `list`/`wait` keep reporting `running` for a task whose owner window died, until some server restarts.

## 9. Other harnesses - NOT RUN (user: Claude Code only for now)
Cleanup: tmux server killed; mockd.mjs daemon still running in the main session's background (task b7oxaphls).

## RE-TEST of fix build e330a1f (branch fix/testing-2-findings; git worktree at scratchpad/wt, detached; script t4n.ts, t5.ts)
4. PASS. IDLE_TIMEOUT=20 + kill -STOP: stopped 24.0 s after STOP (was 29.1; 4 runs, all 24.0). TIMEOUT=20 (IDLE=0): stopped 17.0 s after STOP = 25 s after start (was 30 s).
   `wait` on the stopped task: "Error: stopped by the run guard: idle ... status: stopped" - no model text (empty report).
5. PASS. kill -CONT then send_message immediately (HTTP_TIMEOUT default and 10000; background and foreground): new turn runs, steps 2->5,
   report "second turn done", 3 mock requests; foreground call returned after 9.4 s (the turn itself). Never completed-with-empty-report.
   Extra: send_message while the server is still paused (no CONT, HTTP_TIMEOUT_MS=10000): call returned after 5.0 s as running; ~16 s later task `failed`, wait ->
   "Error: opencode at http://127.0.0.1:<port> did not answer GET /api/agent?location[directory]=... within 10 s (SUBHARNESS_HTTP_TIMEOUT_MS); it may be overloaded or hung". Clear, not silent.
   Not forced: the case where a late interrupt still lands on a running new turn (could not make it happen: after CONT the abandoned interrupt resolved before the turn started),
   so the "turn ended without an answer" error text was not seen.
Regression PASS (t5.ts, mock): foreground agent -> "fg ok" completed 2.9 s; background agent + wait -> "bg ok" completed; stop on a SLEEP 60000 task -> 0.0 s, "stopped by the caller", status stopped;
   send_message after stop -> "after stop", completed.

## Event capture on e330a1f (t6.ts; outputs g6.out = guard stop, c6.out = caller stop; raw /api/event of the opencode server, non-delta events of the session)
Both: kill -STOP at ~10 s; guard: IDLE_TIMEOUT=20, wait for stopped, kill -CONT, immediate send_message (background). caller: `stop` (returned after 10.0 s, "abandoned"),
wait 12 s paused, kill -CONT, immediate send_message.
GUARD (task ends completed, "second turn done"): CONT 34.31, send_message called 34.31 / returned 34.37 (0.1 s). Raw: 34.38 stale OLD-turn events
 (step.started assistantMessageID ...7f001 with started=...417411 i.e. before CONT, tool.failed, step.failed, usage.updated) then `session.execution.interrupted {reason:"user"}` (no turn id),
 THEN 34.46 `session.inbox.enqueued` (new message) + `session.execution.started` + `inbox.delivered`: the new prompt reached opencode only after the stale interrupted (pendingInterrupts wait works).
 New turn: 3 steps then text "second turn done", `session.execution.succeeded` at 43.63; task reported completed 44.38. Session record at end: outcome succeeded, not busy.
CALLER (task ends failed "the turn ended without an answer; it may have been interrupted", but the turn then SUCCEEDS inside opencode): CONT 33.04, send_message called/returned 33.04/33.04 (0.0 s, no wait:
 caller `stop` does not register a pending interrupt). Raw: 33.07 stale OLD-turn step (assistantMessageID ...8278001, started=...418173) with tool.failed, step.failed, 33.10 `session.execution.interrupted {reason:"user"}`,
 33.15 `inbox.enqueued` + `execution.started` (NEW turn). The task was already ended by the stale interrupted/idle (the run listener maps interrupted -> idle; new run subscribed before the prompt landed).
 New turn kept running unobserved: steps at 36.17, 39.23, 42.32, text "second turn done", `execution.succeeded` 42.32. Session record read at 36.05: outcome "interrupted", tokens 300/30; at +12 s: outcome "succeeded", tokens 600/60.
 mock saw all 6 requests (2 from the first turn's remaining calls + the new turn's 3...). So: after the run reports its end (failed), the session is STILL BUSY in opencode (new turn running unobserved) until 42.3 s; its answer is lost to the task report.
Answers to dev's questions: (1) yes, one `session.execution.interrupted {reason:user}` arrives right after CONT; it belongs to the OLD turn (preceded by that turn's failed step whose started timestamp predates CONT; it carries no id; it comes
 BEFORE the new message's inbox.enqueued). (2) Before the stale idle only the OLD turn's step appears; the new turn emits no step before it. (3) Caller-stop case: yes, still busy after the run reports end.
Cause (code): runner.ts caller abort branch (`if (r === "abort") { await interrupt(); ...`, ~line 160 in e330a1f) uses the plain interrupt, not boundedInterrupt, so a `stop` that ops.ts abandons after stopGraceMs (ops.ts ~546-558) leaves no
 entry in pendingInterrupts; send_message (ops.ts ~440-442) therefore does not wait and the stale interrupted ends the new run.

## RE-TEST of 98d1261 (worktree scratchpad/wt2; scripts t6_2.ts, t4n_2.ts, t5_2.ts; outputs g6_2.out c6_2.out h4_2.out i4_2.out)
Note: `bundle.mjs --check` said "stale" in my worktrees while node_modules was a symlink to the main clone's; with a real `npm ci` in wt2 it passes (exit 0). So the 98d1261 bundle is current; the symlink was the cause (e330a1f wt not re-checked with a real install).
4 PASS: IDLE_TIMEOUT=20: stopped 24.0 s after STOP (t4n idle) and t6 guard 24.05 s; TIMEOUT=20 (hard): stopped 17.0 s after STOP (= 25 s after start).
5 guard PASS: CONT 36.28; send_message returned 0.0 s ("Started in the background"); raw: 36.38 stale `execution.interrupted {reason:user}`, 36.48 `execution.started` (new run), new turn steps, text "second turn done" + `execution.succeeded` 45.65; task completed 46.30 ("second turn done", steps 5); session record outcome succeeded, unchanged at +12 s (not busy).
caller-stop PASS: stop returned after 10.0 s ("abandoned"), waited 12 s paused, CONT 34.68, send_message returned 0.0 s; 34.72 stale `interrupted`, 34.80 `execution.started`, text "second turn done" + `succeeded` 43.96; task completed 44.70, wait -> "second turn done", steps 5; session record succeeded at end and +12 s. (e330a1f: failed + session still busy.)
Regression PASS (t5_2.ts): fg "fg ok" completed 2.6 s; bg + wait "bg ok" completed; stop 0.0 s "stopped by the caller"; send after stop -> "after stop" completed.

## Pre-start failure capture on 98d1261 (t7.ts <case>; outputs t7_<case>.out; SUBHARNESS_IDLE_TIMEOUT=30; mock provider + a `dead` provider with baseURL http://127.0.0.1:1/v1)
b1 HTTP 401 (mock `FAIL 401`): order inbox.enqueued 6.37, execution.started 6.38, inbox.delivered, step.started 6.39, step.failed {provider.auth 401}, execution.failed 6.39. Task failed at ~7.2 s: "Error: provider.auth (401): mock failure". Fast, started comes first.
b1 HTTP 500 (`FAIL 500`): execution.started 6.30, step.started, then `session.retry.scheduled` (attempt 2..11, error provider.internal 500, backoff 2 s, 4 s, 9 s, ~10 s ...), a new step.started per attempt; still running (steps 10) at 89 s when the test ended (10 mock requests). No execution.failed within 89 s.
b2 nonexistent model `mock/no-such-model`: subharness `agent` refuses before any prompt: "Error: no model matches "mock/no-such-model"; list the available ones with the models tool" (0 mock requests, no session created).
b3 refused connection (`dead/m1`): execution.started 5.79, step.started, retry.scheduled attempt 2..11 (provider.transport ECONNREFUSED), step.failed + execution.failed at 85.34 (11 attempts); task failed 85.7 s: "Error: provider.transport: ECONNREFUSED: Unable to connect...", steps 11.
 => In every case `execution.started` precedes any failure; no failure without started. Retries emit step.started/retry.scheduled every <= 10 s, which keeps resetting the 30 s idle guard, so the run is not killed by it but reports the error only after opencode's ~85 s of retries (500 case: longer). The retry steps are counted as steps (steps 10/11 for one turn), which could affect the SUBHARNESS_READ_STEPS / STALL_STEPS counters.
(a) second prompt into a running turn (backend.prompt twice, A = "SLEEP 8000\nTEXT A done", B 3 s later with no interrupt): A: inbox.enqueued 5.47, execution.started 5.47, delivered; B: 8.47 `inbox.enqueued` (delivery "steer") with NO new execution.started; 13.56 A's step ends ("A done"), `inbox.delivered` for B, B's step "B done" 13.60, ONE `execution.succeeded` 13.60. Messages: both user + both assistant answers. So a second prompt is queued into the running execution (steer), and delivered at the end of the current step; the single execution ends once, after B.

## FINAL re-test of 44925c8 (worktree scratchpad/wt3 with real `npm ci`; bundle --check exit 0; scripts t6_3.ts, t5_3.ts, t8_3.ts; outputs g6_3.out c6_3.out t8_3.out) - ALL PASS
5 guard: STOP 10.88, guard stop reached 34.92 (24.0 s after STOP); CONT 34.93, send_message returned 0.0 s; stale `execution.interrupted` 34.96, then inbox.enqueued + `execution.started` 35.03 (new turn); text "second turn done" + `execution.succeeded` 44.18; task completed 44.94, steps 5, report "second turn done"; session outcome succeeded, unchanged at +12 s.
caller-stop: stop returned after 10.0 s (abandoned), waited 12 s paused, CONT 32.90, send_message 0.0 s; stale interrupted 32.97, new `execution.started` 33.05; "second turn done" + succeeded 42.19; task completed 42.92, steps 5; session outcome succeeded, unchanged at +12 s.
steer through subharness (t8_3.ts): background task mid `SLEEP 10000`; send_message after 3 s -> isError "Error: task <id> is already running; wait for it or stop it first" (refused; 1 mock request only); wait -> "first done", completed.
Regression: fg "fg ok" 2.1 s; bg+wait "bg ok"; stop 0.0 s "stopped by the caller"; send after stop "after stop" completed.
