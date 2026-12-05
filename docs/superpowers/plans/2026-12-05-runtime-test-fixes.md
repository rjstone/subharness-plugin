# Runtime test fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix two bugs found by the v0.2.2 runtime tests: loose model names whose matches differ only by a `:tag` suffix stay ambiguous, and a run-guard stop on an unresponsive opencode lands 100+ s late.

**Architecture:** Task 1 changes only `resolveModel()`'s "same model" check and its pick within a provider. Task 2 bounds the two backend calls a guard stop waits on (`interrupt`, `lastReply`) with a grace period, so the record reaches `stopped` soon after the verdict.

**Tech Stack:** TypeScript run directly by Node ≥ 22.18, `node:test`, esbuild bundle in `mcp/dist/server.js`.

**Spec:** `docs/superpowers/specs/2026-12-05-model-suffix-tiebreak-design.md` (task 1); task 2's design is in this plan (approved by the user in chat, 2026-12-05).

## Global Constraints

- Branch `fix/runtime-test-findings`; never push `main`.
- A change under `mcp/src` is committed together with the rebuilt `mcp/dist/server.js` (`node mcp/scripts/bundle.mjs`).
- Before each commit: `bash scripts/ci.sh && node mcp/scripts/bundle.mjs --check` pass.
- Template-shared files (scripts/build.ts, generate.ts, types.ts, frontmatter.ts, release.sh, .tests/build.test.ts, tsconfig.json, CLAUDE.md, workflow callers, AGENTS.md below the marker) are not touched.
- Conventional commits; end each message with the session's Co-Authored-By and Claude-Session lines.

## Review Focus

- A `:tag` in the middle of an id or a name with several colons (`a:b:c`): only a trailing `:tag` of the last id segment is dropped.
- A query that names the variant word (`"glm 5.3 flash tee"`) must still resolve to the `:tee` id, not the plain one.
- A provider that has only the `:tag` variant (no plain id) still wins as the preferred provider.
- Guard stop while opencode answers normally must keep today's behaviour: the partial reply is in the report.
- A guard stop must not leave a timer running (the test runner would hang on exit).

---

### Task 1: `:tag`-insensitive tie-break in `resolveModel`

**Files:**
- Modify: `mcp/src/models.ts` (`modelKey` use in `resolveModel`, the preferred and maker picks)
- Test: `mcp/test/models.test.ts`
- Modify: `TODO.md` (tick the item under "Runtime test findings")

**Interfaces:**
- Produces: `resolveModel(query, models, preferred): Resolution`, unchanged signature.

- [ ] **Step 1: Write the failing tests** (use the file's helper `m(id, name)`):

```ts
const GLM = [
  m("cline-pass/cline-pass/glm-5.3-flash", "GLM 5.3 Flash"), m("console-hugging-face/zai-org/GLM-5.3-Flash", "GLM 5.3 Flash"),
  m("opencode-go/glm-5.3-flash", "GLM 5.3 Flash"), m("openrouter/z-ai/glm-5.3-flash", "GLM 5.3 Flash"),
  m("openrouter/z-ai/glm-5.3-flash:tee", "GLM 5.3 Flash (TEE)"), m("openrouter/z-ai/glm-5.3-flashx", "GLM 5.3 FlashX"),
];
test("resolveModel: a trailing :tag and case do not make a different model; the preferred provider wins", () => {
  assert.deepEqual(resolveModel("glm 5.3 flash", GLM, ["opencode-go"]), { id: "opencode-go/glm-5.3-flash" });
});
test("resolveModel: within the chosen provider the plain id beats its :tag variant", () => {
  assert.deepEqual(resolveModel("glm 5.3 flash", GLM, ["openrouter"]), { id: "openrouter/z-ai/glm-5.3-flash" });
});
test("resolveModel: a provider with only the :tag variant still wins when preferred", () => {
  const ms = [m("a/glm-5.3-flash", "GLM 5.3 Flash"), m("b/z/glm-5.3-flash:free", "GLM 5.3 Flash (free)")];
  assert.deepEqual(resolveModel("glm 5.3 flash", ms, ["b"]), { id: "b/z/glm-5.3-flash:free" });
});
test("resolveModel: naming the variant word picks the variant", () => {
  assert.deepEqual(resolveModel("glm 5.3 flash tee", GLM, []), { id: "openrouter/z-ai/glm-5.3-flash:tee" });
});
test("resolveModel: other id differences stay ambiguous (-it, a google. prefix)", () => {
  const ms = [m("amazon-bedrock/google.gemma-4-31b", "Gemma 4 31B"), m("openrouter/google/gemma-4-31b-it", "Gemma 4 31B"),
    m("openrouter/google/gemma-4-31b-it:free", "Gemma 4 31B (free)")];
  assert.ok("candidates" in resolveModel("gemma 4 31b", ms, ["openrouter"]));
});
```

The existing "ambiguous gives candidates" test (different models) must keep passing unchanged.

- [ ] **Step 2: Run** `cd mcp && node --test test/models.test.ts`. Expected: the first, second and third new tests FAIL (candidates returned); the variant and gemma tests may already pass.

- [ ] **Step 3: Implement in `mcp/src/models.ts`:** a `sameModelKey(m: ModelInfo): string` = `modelTokens(modelKey(m).replace(/:[^:/]*$/, "")).join(" ")`; use it in the "all one model" check instead of `modelKey`. For the preferred provider and for the maker rule, when several matches share the chosen provider, take the one whose last id segment has no `:` suffix, else the first. Update the doc comment above `resolveModel` to say so.

- [ ] **Step 4: Run** `cd mcp && node --test test/models.test.ts`. Expected: all pass.

- [ ] **Step 5: Rebuild, check, commit:** `node mcp/scripts/bundle.mjs`, tick the TODO item, `bash scripts/ci.sh && node mcp/scripts/bundle.mjs --check`, then commit `fix(models): ignore a trailing :tag when breaking ties between providers` with `mcp/src/models.ts mcp/test/models.test.ts mcp/dist/server.js TODO.md`.

### Task 2: a guard stop does not wait on an unresponsive opencode

**Files:**
- Modify: `mcp/src/runner.ts` (`RunDeps`, the guard-stop branches at the `v.kind === "stop"` and `t.kind === "stop"` sites, the `lastReply` read after the loop)
- Modify: `mcp/src/ops.ts:187` (pass the grace to `runTask`)
- Modify: `mcp/test/fake-backend.ts` (a `lastReplyHangs` flag like `interruptHangs`)
- Test: `mcp/test/tools.test.ts`
- Modify: `TODO.md` (record the idle-stop bug as fixed, close the unreproduced editor write as a model quirk, mark the 45 s test as passed)

**Interfaces:**
- Produces: `RunDeps.guardGraceMs?: number` (default 5000): the longest a guard stop waits for `interrupt` and then for `lastReply`.
- Consumes: `FakeBackend.interruptHangs`, `releaseInterrupts()`; the `setup(env, prepare, progressMs, stopGraceMs)` helper in `tools.test.ts`.

- [ ] **Step 1: Write the failing test** in `tools.test.ts`:

```ts
test("an idle-timeout stop does not wait for an opencode that stopped answering", async () => {
  const t = await setup({ SUBHARNESS_IDLE_TIMEOUT: "1" }, undefined, undefined, 300);
  try {
    t.backend.delayMs = 60_000;          // the turn never finishes and emits nothing
    t.backend.interruptHangs = true;     // nor does opencode answer the interrupt
    t.backend.lastReplyHangs = true;     // or the reply read
    const r = await t.call("agent", { prompt: "x", description: "idle", run_in_background: true });
    const id = taskId(r.text)!;
    const started = Date.now();
    const w = await t.call("wait", { task_id: id, timeout: 10 });
    assert.ok(Date.now() - started < 4000, "stopped within the idle limit plus the grace");
    assert.match(w.text, /status: stopped/);
    assert.match(w.text, /run guard: idle/);
  } finally {
    t.backend.releaseInterrupts();
    t.backend.lastReplyHangs = false;
    await t.close();
  }
});
```

Check `wait`'s argument name and the idle-timeout variable's accepted minimum in `config.ts` before running; adjust the literal values, not the assertions.

- [ ] **Step 2: Run** `cd mcp && node --test test/tools.test.ts --test-name-pattern "idle-timeout stop"`. Expected: FAIL (wait times out with the task still running).

- [ ] **Step 3: Implement:** add `lastReplyHangs` to `FakeBackend.lastReply` (hangs until `releaseInterrupts()`). In `runner.ts`, a helper `bounded<T>(p: Promise<T>, ms: number): Promise<T | undefined>` (Promise.race with a timer that is always cleared); in both guard-stop branches set `outcome` first, then `await bounded(interrupt(), grace)`. After the loop, when `outcome.status !== "completed"`, read `lastReply` through `bounded` (an undefined result leaves the report empty). Nudges keep their current unbounded `interrupt`. `ops.ts` passes `guardGraceMs: Math.min(stopGraceMs, 5000)` where `stopGraceMs` is already in scope there (move it if it isn't).

- [ ] **Step 4: Run** `cd mcp && node --test test/tools.test.ts` and `node --test test/*.test.ts`. Expected: all pass, including the existing stop tests.

- [ ] **Step 5: Rebuild, check, commit:** update `TODO.md`, `node mcp/scripts/bundle.mjs`, `bash scripts/ci.sh && node mcp/scripts/bundle.mjs --check`, commit `fix(runner): a guard stop no longer waits on an unresponsive opencode` with the changed files and `mcp/dist/server.js`.
