# SDD ledger — plan: docs/superpowers/plans/2026-12-03-subharness-v0.1.md
Spec: docs/superpowers/specs/2026-12-03-subharness-design.md (read)

Ruling: execute on `main`, committing and pushing per task — repo AGENTS.md says "commit straight to main" and the user approved the plan whose Global Constraints say so — cost if wrong: history on main instead of a branch (revertable).
Ruling: `.superpowers/` excluded via .git/info/exclude, not .gitignore — .gitignore is template-shared — cost: none.

## Pre-flight scan
| Pair / task | Produces vs consumes | Finding |
|---|---|---|
| T2 / T9 | server.ts createServer(deps) | consistent (T9 wires deps) |
| T3 -> T5,T8,T9 | Config fields | consistent names |
| T4 -> T8,T9 | TaskRecord.counters shape | consistent |
| T5 -> T6 | extraAgents: Record<string,unknown> injected at backend start | T6 later supplies pluginAgents(); T5 tests use a dummy record. OK |
| T5 -> T8,T9 | BackendEvent, ModelInfo | consistent |
| T6 -> T9 | agent names subharness-reader/editor | consistent |
| T7 -> T9 | resolveProjectDir, createWorktree, changedFiles | consistent |
| T1 -> T5,T6 | endpoint/env/permission syntax | T5/T6 must follow the T1 note; if T1 finds a capability missing, its fallback applies |
| each task self-consistency | tests vs code vs files | T1-T10 consistent; T5/T6 live tests gated by SUBHARNESS_LIVE=1 |

## Progress
Task 1: dispatched (base dffac9c, implementer sonnet)
Task 1: implementer DONE_WITH_CONCERNS (d815e67). Concerns ruled:
Ruling: credentials live in opencode.db under XDG_DATA_HOME, so the private server does NOT see keys saved with `opencode auth`; v0.1 relies on provider keys in env vars / config `{env:...}` (inherited) and opencode's own models (no key) — copying the user's db would copy their secrets and history; a later opt-in can add it — cost if wrong: users with only db-saved keys must export env vars; tell the user + README.
Ruling (for T6): permission patterns are matched literally (`ls*` allowed `ls > f`); reader agent must add, after the allows, deny rules for shell metacharacters (`>`, `<`, `;`, `&`, `|`, `$(`, backtick) and T6 tests must prove `ls > f`, `cat x; rm y`, `git log | sh` are blocked — design anti-goal: no write in read-only mode — cost: some legit piped reads fail.
Ruling (for T5,T6): use only allow/deny effects, never `ask` (hangs headless runs).
Ruling (for T5): poll GET /api/agent and /api/model for a location until non-empty (lazy catalog) before creating sessions; never run opencode CLI subcommands without --standalone (they start the shared service).
Ruling (for T5,T9): model/agent/variant are session-level (POST /api/session or /model, /agent); prompt body carries text only.
Ruling: live tests may hit free-model 429 limits; live tests must report 429 as SKIP with the provider message, not FAIL — cost: live coverage depends on quota.
Task 1: complete (commits dffac9c..d815e67, review clean, 5 minor noted)
Task 2: implementer DONE_WITH_CONCERNS (30a2ad5), observations only
Task 2: review — 1 Important (version literal in server.ts + mcp/package.json), 4 minor (see task-2-review.md; deferred to final review)
Ruling: version comes from plugin.config.json at bundle time via esbuild `define` (`__SUBHARNESS_VERSION__`), with a runtime fallback that reads ../../plugin.config.json relative to the source when not bundled (tests); mcp/package.json drops `version` (private package) — single source rule in AGENTS.md — cost: a later npm publish job must inject the version.
Task 2: fix round 1/5 (1 addressed, 0 open; commits 30a2ad5..ab4886a)
Task 2: complete (commits d815e67..ab4886a, review clean after fix)
Task 3: implementer DONE (e4ac963)
Task 3: minor (deferred): 4 items in task-3-review.md (huge ints, ${ only, case-sensitive mode, test gaps)
Task 3: complete (commits ab4886a..e4ac963, review clean)
Task 4: implementer DONE (5076584)
Task 4: minor (deferred): 5 items in task-4-review.md (onQueued throw leaks slot, upsert by reference, stale tmp, weak load validation, test tmp dirs)
Task 4: complete (commits e4ac963..5076584, review clean)
Task 5: dispatched (base 5076584, implementer opus; rulings 1-8 in dispatch: XDG dirs, no db copy, session-level model/agent, lazy catalog poll, serve only, allow/deny only, live 429=skip, nice+process group)
Task 5: implementer DONE_WITH_CONCERNS (2026b64). Rulings:
Ruling (C1, fix now): private server data dirs become stable `<stateDir>/opencode/{data,state,cache}` (no pid) — spec requires resume across restarts; spikes showed two servers on one data dir work (both ours, mixing is harmless) — cost: concurrent subharness servers in one plugin-data dir share a sqlite db (spike: no lock errors).
Ruling (C2, for T9): main() calls backend.stop() on SIGINT, SIGTERM, SIGHUP and stdin end/close — design: private server stops when the MCP server exits.
Ruling (C3, for T9/T10): shared/url modes can't inject plugin agents; `agent` with a subharness-* type in those modes fails with a clear message saying read-only enforcement needs private mode (or the agents defined in the user's opencode config); README documents it — anti-goal: never silently run without the read-only agent.
Ruling (C4, T10 docs): Windows untested; README says Linux/macOS tested.
Ruling (C5): no-model prompt covered by T10 acceptance.
Ruling (C6): agents() keeps all non-hidden agents — design lists general/explore/plan/build as valid types.
Task 5: C1 fixed by implementer (8119271) before review
Task 5: review — 1 Important (dead private server never respawned), 5 minor (task-5-review.md, deferred)
Ruling: spec text "uses the user's auth" and "never write the same files" is amended by the earlier rulings (db-saved keys not visible; servers sharing one stateDir share one db); Task 10 updates the design doc and README accordingly — cost: none beyond docs.
Task 5: fix round 1/5 (1 addressed, 0 open; commits 8119271..aa87caf); minor (deferred): startup-exit race (task-5-rereview-1.md)
Task 5: complete (commits 5076584..aa87caf, review clean after fix)
Task 6: dispatched (base aa87caf, implementer opus; rulings: deny-default + allowlist + trailing metachar/flag denies, evaluator unit tests, live mock test)
Task 6: implementer DONE (d256830)
Ruling: keep the implementer-added denies (git --ext-diff, rg --pre, execute/subagent for reader, .env read deny) — they narrow the reader toward the read-only promise — cost: a few rare harmless commands fail.
Task 6: minor (deferred): reader can still `cat .env` via shell; unit evaluator stricter than opencode for pipes
Task 6: review ❌ — 2 Critical (quoting/escape bypasses of find/git denies; rg --hostname-bin runs programs), 2 Important (webfetch/websearch not denied; tests can't see evasion), 4 minor (task-6-review.md)
Ruling (fix round 1): keep the user's allowlist choice but shrink it to tools with no program-running or file-writing options: `ls`, `cat`, `head`, `tail`, `wc`, `pwd`, `git status`, `git log`, `git diff`, `git show`; drop `find` and `rg`/`grep` from the shell (opencode's glob/grep/read tools cover them). After the allows, deny any command containing a quote ('  "), backslash, `$`, `{`, `}`, backtick, `*`, `?`, `[`, `~`, `=`, or the metacharacters already denied; deny git arguments starting `--o`, `--e`, `--no-i`, `--t` (textconv), `--p` (pager-ish), `-c`, `-C`, `-O`. Deny `webfetch` and `websearch` for the reader. — the anti-goal outranks convenience; regex text-matching can't be made safe while quoting/expansion are allowed — cost: readers lose globbing, piping and web access; may need a config option later.
Ruling: accept implementer deviation — opencode maps \ to / and has no escape for * ?, so those chars cannot be denied by pattern; git-option escape prefixes denied instead; keep strict --o/--p/= denies (oneline/pretty/format lost) — safety first — cost: fewer git log formats.
Task 6: fix round 1/5 (3 addressed, 1 open — tab-separated git options bypass; commits d256830..bdc5f38)
Ruling: keep --sh (denies --short; -s still works) — git accepts abbreviations, narrower prefixes risk --sho-style bypass — cost: --short unavailable.
Task 6: fix round 2/5 (1 addressed, 1 new open — tail follow via grouped short options; commits bdc5f38..7f959d3)
Ruling: drop `tail` from the reader allowlist instead of chasing its option spellings — read tool covers it; hangs like `cat /dev/zero` are left to the Task 8 idle/hard-timeout guards — cost: no shell tail.
Task 6: minor (deferred): cat /dev/zero, head -c huge /dev/zero DoS until guards stop the run
Task 6: fix round 3/5 (1 addressed, 0 open; commits 7f959d3..bf2c80e)
Task 6: complete (commits aa87caf..bf2c80e, clean after 3 fix rounds)
Task 7: implementer DONE (daa5d9b), no RED observed
Task 7: minor (deferred): 5 items in task-7-review.md
Ruling (for T9): an explicit `cwd` that doesn't exist is an error, not a fallback; task ids are validated (opencode session id charset `^[A-Za-z0-9_-]+$`) before use in worktree paths/branches — spec: never edit outside the worktree — cost: none.
Task 7: complete (commits bf2c80e..daa5d9b, review clean)
Task 8: implementer DONE (96c739f)
Task 8: ⚠ types-match item resolved by passing typecheck; minor (deferred): 4 items in task-8-review.md
Task 8: complete (commits daa5d9b..96c739f, review clean)
Task 9: dispatched (base 96c739f, implementer opus; rulings 1-11 in dispatch incl. signals->stop, shared/url agent refusal, cwd/taskId validation, non-reader types need worktree)
Ruling: only subharness-reader may run without isolation in v0.1; other types need isolation:"worktree" — spec: nothing edits the host tree, and opencode built-ins (build/general) can edit — cost: explore/plan need a worktree too.
Task 9: implementer DONE_WITH_CONCERNS (82a66f5). Rulings:
Ruling: nudge = interrupt then prompt when idle — safe without knowing mid-turn semantics — cost: one wasted partial turn.
Ruling: guard stops end `stopped` with the reason in `error` — distinguishes guard stops from provider failures — cost: none.
Ruling: worktree named w<hex> before the session exists (deviates from branch subharness/<taskId>); accept; orphan worktree when session creation fails → minor (deferred) for final review.
Ruling: wait on unknown id adopts as `interrupted` with "state unknown" — Backend has no status call — cost: caller must send_message to continue.
Task 9: review — 2 Important (send_message check-then-act race; tick timer reset starves checkTime), 7 minor (task-9-review.md, deferred), 2 ⚠ items.
Ruling (⚠1, confirmed real gap): editor/other editing agents must not write outside their worktree; implementer checks opencode 2.4.4's permission for paths outside the session directory (e.g. an external-directory rule) and denies it for every agent subharness runs with isolation; if opencode can't enforce it for the shell, document "editor shell is not sandboxed" for Task 10 — anti-goal — cost: none.
Ruling (⚠2): also prune on each `list` call — spec: results kept 7 days — cost: none.
Task 9: fix round 1/5 (I1, I2, ⚠2 addressed; ⚠1 partial — editor shell can write outside worktree; commits 82a66f5..c577288). Minor (deferred): review minors 2,3,6,7; flaky opencode.live test 3; unknown-model 3 s retry delay.
Ruling (round 2): editing agents (subharness-editor and any type run with isolation) get NO shell by default; opt-in env SUBHARNESS_EDITOR_SHELL=true (Config.editorShell, default false) allows it and is documented as not sandboxed — anti-goal outranks convenience; the user said direct/unsafe editing needs more thought — cost: editors can't run builds/linters unless opted in.
Task 9: fix round 2/5 (I1, I2, ⚠2 addressed; ⚠1 open — committed symlink escape; commits c577288..cb38c80). Minor (deferred): mistyped model ~3 s x2 delay.
Ruling (round 3): refuse `isolation:"worktree"` when the new worktree contains a tracked symlink (git ls-files -s mode 120000) whose target resolves outside the worktree — error names the link(s); and deny `execute`, `webfetch`, `websearch` for every isolated agent (execute can schedule automations that outlive the task and create/remove worktrees) — anti-goal — cost: repos with outward symlinks can't use editing; editors have no web.
Ruling: symlink check once at start is enough for default mode (no tool creates symlinks); opt-in shell mode is already documented as unsandboxed — cost: none.
Task 9: minor (deferred): opencode.live mock test flaky on lazy provider load (ensureLocation should wait for expected provider)
Task 9: fix round 3/5 (execute/web deny addressed; ⚠1 still open — 2 Critical: dangling-symlink `..` bypass of outwardSymlinks; worktree .git overwrite → core.fsmonitor runs on host via changedFiles; commits cb38c80..10027eb)
Ruling (round 4): (a) any tracked symlink whose target is dangling, absolute, contains a `..` segment, or whose realpath is outside → outward (refuse isolation); (b) deny edit/write (and read is fine to keep) on `.git` and `.git/**` and `**/.git`, `**/.git/**` for every isolated agent; (c) every git command subharness runs against a worktree uses `--git-dir=<main repo common dir>/worktrees/<name>` + `--work-tree=<worktree>` resolved at creation time (stored in the TaskRecord), plus `-c core.fsmonitor=false -c core.hooksPath=/dev/null -c core.untrackedCache=false`, and env GIT_CONFIG_NOSYSTEM=1, GIT_TERMINAL_PROMPT=0 — the runner must never read a .git file inside the worktree — cost: repos using relative in-repo symlinks with `..` can't use editing.
Task 9: fix round 4/5 (C1, C2 addressed; 1 new Important — case-insensitive .git spellings on macOS/Windows; commits 10027eb..c9d25dd). Minor: adminDir failure leaves worktree.
Ruling (round 5): (a) createWorktree records the worktree `.git` file's bytes; before reporting, the runner checks it is still a regular file with identical bytes — if not, restore it and mark the task failed with "worktree .git was modified"; (b) deny patterns cover all case spellings of `.git` (enumerate the 16 case variants) plus Windows `git~1` and trailing-dot `.git.`; (c) inject `formatter: false` and `lsp: false` into subharness's opencode config (private mode) — closes host execution via project formatter configs; (d) adminDir failure cleans up via removeWorktree — cost: none.
Task 9: fix round 5/5 (round-5 finding addressed; 2 new open; commits c9d25dd..a2b3fd0) — BREAKER tripped.
Task 9: Ruling: Critical — isolated agent can write <worktree>/.opencode/plugin/x.js and opencode loads it on the host — real and load-bearing (editing safety promise, Task 10 acceptance): smallest change = (1) deny edit/write on `.opencode`, `.opencode/**`, `**/.opencode`, `**/.opencode/**`, `opencode.json`, `opencode.jsonc`, `**/opencode.json`, `**/opencode.jsonc` in all case spellings for every isolated agent; (2) start the private server with OPENCODE_DISABLE_PROJECT_CONFIG=1 if it is honoured (verify live that a pre-existing worktree `.opencode/plugin` is NOT loaded with it); carried into Task 10 dispatch as step 0, reviewed with Task 10.
Task 9: Ruling: Important — shutdown skips the .git integrity check — real: at startup, after markRunningInterrupted, run restoreDotGit for every edit-mode record with a stored .git snapshot and mark tampered ones failed with the restore message; carried into Task 10 step 0.
Task 9: complete (commits 96c739f..a2b3fd0, 2 findings carried to Task 10 by ruling)
Task 10: dispatched (base a2b3fd0, implementer opus; step 0 = Task 9 carried fixes; release deferred to after final review — Ruling: release after the whole-branch review so a v0.1.0 tag never points at unreviewed code)
Task 10: implementer DONE_WITH_CONCERNS (1673238, e073c9c, 1fc919d); acceptance 9/9 (restart approximated headless)
Ruling: `?`-wildcard case patterns for .opencode/opencode.json accepted — exhaustive lists exceed the env var limit; over-matching is the safe side.
Task 10: minor (deferred): agents.live temp dirs left in /tmp; stop reads "Error: stopped by the caller"
Task 10: ⚠1 checked: build.ts --check clean; ⚠3 Ruling: free-marked opencode-go model counts as "free model" (Zen free tier was 429) — cost: Zen path unverified.
Task 10: minor (deferred): 8 in task-10-review.md (in-repo symlink to .opencode past string denies; duplicate error string; startup .git restore repeats; README state-dir env note; design doc macOS line)
Task 10: complete (commits a2b3fd0..1fc919d, review clean)
Final review: NOT READY — 1 Critical (allow-all default: MCP/custom/plugin tools unconfined), 4 Important (reader reads outside project incl. secrets; question tool hangs; registry unsafe across concurrent servers; built-in isolated types rely on unverified session perms), 7 minor (5 pre-release per final-review.md).
Ruling (C1, I2): every subharness agent's rules start with deny-all tools, then allow only read, glob, grep, list (if a tool), skill, todo-style tools that only touch session state, the reader's shell allowlist, and edit/write for the editor — allowlist-first is the only robust form — cost: new opencode tools are unavailable until allowlisted.
Ruling (I1): reader confined to the project directory (deny external_directory / outside paths for read/glob/grep/list) and `.env` (all case spellings, any path) denied for read tools and as a shell argument — keys/secrets must not go to third-party models by default — cost: readers can't look outside the project.
Ruling (I3): registry records an owner pid per task; saves merge with the on-disk file under a lock file (O_EXCL lock with stale-lock timeout); startup only marks/restores tasks whose owner pid is dead; send_message refuses tasks owned by a live other process — multiple Claude windows share plugin data — cost: small complexity.
Ruling (I4): in v0.1 `isolation:"worktree"` is allowed only with `subharness-editor` (opencode built-ins refused with a clear message); readers only `subharness-reader` — removes reliance on unverified session-level permissions — cost: opencode's own agents unusable in v0.1; README/skill updated.
Fix wave: DONE_WITH_CONCERNS (45aeb46..94e913d).
Ruling: keep opencode grep for readers; .env via grep in non-git/unignored dirs and committed .env via git show remain documented limits — grep is the reader core tool; the host agent has the same reach — cost: a .env not covered by .gitignore can reach the model.
Fix wave re-review: all ADDRESSED, no new Critical/Important. Minor (deferred): pid reuse after reboot; stale-lock check-then-delete race; dead window tasks shown running until restart; weak live MCP check.
Whole-plugin review (2026-12-04): 5 Important (I1 broad project dir and secrets; I2 reader follows symlinks out; I3 no HTTP timeouts, unbounded stop; I4/I5 merge guidance runs repo hooks), minors M1-M5 fixed in this wave, 5 minors deferred to TODO.md.
Ruling (I1): refuse `/`, the home directory (os.homedir() and $HOME, realpath'd) and its ancestors as project directory for every agent unless SUBHARNESS_ALLOW_BROAD_DIR=true; deny the reader's read/glob tools well-known secret locations (.ssh, .aws, .gnupg, .netrc, .config/gh, .claude/.credentials*, .docker/config.json, .kube; /proc/*/environ, cmdline) — keys must not reach a third-party model even with the opt-in — cost: a project at or above home needs the opt-in; opencode's grep tool takes its pattern as resource, so no path rule reaches it.
Ruling (I2): don't refuse a reader whose git project tracks symlinks leading outside it; add a one-line warning naming up to 5 to the `agent` result, and document the limit — reading is the user's trust decision, and the check is cheap (git ls-files) — cost: untracked symlinks are not checked.
Ruling (I3): opencode API calls time out (SUBHARNESS_HTTP_TIMEOUT_MS, default 60 s; the event stream exempt); `stop` waits at most 10 s, then marks the task stopped with the reason and releases the limiter slot once — a hung opencode must not hang the host's tool calls or hold a slot — cost: an abandoned run may still finish in opencode unseen.
Ruling (I4+I5): the skill tells the host agent to review the whole diff first, naming hook and tool config files, and to take changes without running repo hooks (git apply --index from the user's tree, or commit and merge with core.hooksPath=/dev/null and --no-verify) — committing or running tools in the repo can execute files the subagent wrote — cost: a longer merge section.
Ruling (M3): refuse to adopt an unknown session whose directory is under <stateDir>/worktrees ("this was an editing task whose record expired; start a new task") — its session rules would not match a read-only record — cost: an expired editing task can't be continued.
Ruling (M4): on send_message of an editing task, replace its session rules with the current ones (PATCH /api/session/{id}, live-checked to replace them in opencode 2.4.4); the record stores the shell setting (missing = false) — a turned-off SUBHARNESS_EDITOR_SHELL must reach old tasks — cost: one extra request per resume.
Ruling (M5): `wait` polls the shared task list every second for tasks another window runs — it returned at once before — cost: a registry read per second per such task.
Fix wave 2 re-review (575665f..5799506): no Critical/Important; 6 minors, rulings below.
Ruling (M3 follow-up): the expired-editing-session check compares the raw and resolved forms of both the session directory and <stateDir>/worktrees (a missing path resolved through its deepest existing ancestor), and every adopted session gets its session rules cleared (PATCH with an empty list) before it is taken over; if that PATCH fails the adoption is refused — the path check alone misses a moved or re-pointed state dir, and a session keeping editor rules under a read-only record breaks the reader's promise — cost: one extra request per adoption.
Ruling (M5 follow-up): `wait` stops following a task whose owner process has exited, marks it interrupted as a restarting server would (with the same worktree .git check) and says its run state is unknown — polling a dead window's task only burned the wait — cost: none.
Ruling: README says that after `stop` gives up, the run may go on inside opencode with its slot already freed (concurrency briefly above SUBHARNESS_MAX_TASKS; an immediate send_message may hit a busy session) — the I3 cost, stated where users read about stop — cost: none.
Ruling: README and agents.ts say glob's permission resource is its pattern (opencode 2.4.4), so the secret-location denies don't stop a broad glob listing file names inside such a folder in the project (names only; outside the project the outside-directory check applies), and that the .env grep rules only match grep's pattern — the docs claimed more than the rules do — cost: none.
Ruling: the stop grace-timer overwrite race is deferred to TODO.md — microtasks drain before the timer fires, so no reachable window was found and a guard would be untestable — cost: none.
Ruling: the private opencode server gets an allowlisted environment (`opencodeEnv`, mcp/src/env.ts: basics, locale, proxy/CA, OPENCODE_*, XDG_CONFIG_HOME, provider credential patterns and the provider names opencode 2.4.4 reads; CLAUDE*, CCR_*, SUBHARNESS_*, MCP_* excluded; bare *_TOKEN and GITHUB_TOKEN not passed) plus SUBHARNESS_PASS_ENV (exact names override the exclusions, `PREFIX*` entries don't) — opencode hands its environment to the shell tool, so an editor with SUBHARNESS_EDITOR_SHELL could read the host's session tokens — cost: a provider variable outside the list needs SUBHARNESS_PASS_ENV.
Ruling (env allowlist review): add the Windows basics (SystemDrive, USERNAME, HOMEDRIVE/HOMEPATH, ProgramFiles(x86), CommonProgramFiles, ...) and replace the AZURE_ prefix with the two Azure resource names opencode 2.4.4 reads; README says every passed variable is readable by an editor shell and SSH agent/git env are not passed — Windows tools break without SystemDrive, AZURE_ passed client secrets and DevOps PATs — cost: other Azure settings need SUBHARNESS_PASS_ENV.
