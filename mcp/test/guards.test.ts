import { test } from "node:test";
import assert from "node:assert/strict";
import { RunMonitor } from "../src/guards.ts";
import type { Config } from "../src/config.ts";
import type { BackendEvent } from "../src/backend.ts";

function cfg(o: Partial<Config> = {}): Config {
  return {
    server: { kind: "private" }, opencodeBin: "opencode", foregroundSeconds: 45,
    idleTimeoutSeconds: 10, hardTimeoutSeconds: 100, loopCompactions: 2, stallSteps: 3, readSteps: 3,
    maxNudges: 2, maxTasks: 4, lowPriority: true, editorShell: false, shellModes: ["none", "sandbox", "allowlist"], shellAllow: [], legacyEditorShell: false, maxOutputChars: 1000, httpTimeoutMs: 60000, allowBroadDir: false, preferredProviders: [], passEnv: [],
    stateDir: "x", stateDirSet: false, dirs: { state: "x", config: "x/config", server: { XDG_DATA_HOME: "x/d", XDG_STATE_HOME: "x/s", XDG_CACHE_HOME: "x/c" } }, ...o,
  };
}
const step: BackendEvent = { type: "step" };
const edit: BackendEvent = { type: "edit", path: "a.ts" };
const compaction: BackendEvent = { type: "compaction" };

function feed(m: RunMonitor, evs: BackendEvent[], now = 0) {
  return evs.map((e) => m.observe(e, now));
}

test("edit mode: stallSteps steps without an edit nudge (stall)", () => {
  const m = new RunMonitor(cfg(), "edit");
  const v = feed(m, [step, step, step]);
  assert.deepEqual(v[1], { kind: "ok" });
  assert.equal(v[2].kind, "nudge");
  assert.equal((v[2] as any).reason, "stall");
  assert.equal((v[2] as any).message, "You have taken many steps without editing a file. Write the first change now and continue file by file.");
});

test("an edit resets the stall and loop counts", () => {
  const m = new RunMonitor(cfg(), "edit");
  assert.deepEqual(feed(m, [step, step, edit, step, step, compaction, edit, compaction]).map((v) => v.kind), Array(8).fill("ok"));
  assert.deepEqual(m.counters, { steps: 4, edits: 2, compactions: 2, nudges: 0 });
});

test("loopCompactions compactions without an edit nudge (loop)", () => {
  const m = new RunMonitor(cfg(), "edit");
  const v = feed(m, [compaction, compaction]);
  assert.equal(v[0].kind, "ok");
  assert.deepEqual(v[1], {
    kind: "nudge", reason: "loop",
    message: "You have compacted your context without changing any file. Make the next concrete change now, one file at a time.",
  });
});

test("a nudge restarts the count", () => {
  const m = new RunMonitor(cfg(), "edit");
  assert.equal(feed(m, [step, step, step])[2].kind, "nudge");
  m.nudged();
  assert.equal(m.counters.nudges, 1);
  assert.deepEqual(feed(m, [step, step]).map((v) => v.kind), ["ok", "ok"]);
  assert.equal(m.observe(step, 0).kind, "nudge");
});

test("nudge budget: beyond maxNudges stop with the matching reason", () => {
  const m = new RunMonitor(cfg({ maxNudges: 1 }), "edit");
  feed(m, [step, step, step]);
  m.nudged();
  assert.deepEqual(feed(m, [step, step, step])[2], { kind: "stop", reason: "stalled" });
  const l = new RunMonitor(cfg({ maxNudges: 0 }), "edit");
  assert.deepEqual(feed(l, [compaction, compaction])[1], { kind: "stop", reason: "looping" });
});

test("read mode: readSteps nudge, never stall, budget stop is over-budget", () => {
  const m = new RunMonitor(cfg({ stallSteps: 1, loopCompactions: 1, maxNudges: 1 }), "read");
  const v = feed(m, [step, compaction, step, step]);
  assert.deepEqual(v.map((x) => x.kind), ["ok", "ok", "ok", "nudge"]);
  assert.equal((v[3] as any).reason, "read-budget");
  assert.equal((v[3] as any).message, "You have read enough. Answer now from what you have.");
  m.nudged();
  assert.deepEqual(feed(m, [step, step, step])[2], { kind: "stop", reason: "over-budget" });
});

test("edit mode ignores readSteps", () => {
  const m = new RunMonitor(cfg({ stallSteps: 0, readSteps: 1 }), "edit");
  assert.deepEqual(feed(m, [step, step, step, step]).map((v) => v.kind), Array(4).fill("ok"));
});

test("thresholds of 0 disable guards", () => {
  const m = new RunMonitor(cfg({ stallSteps: 0, loopCompactions: 0 }), "edit");
  assert.deepEqual(feed(m, Array(20).fill(step).concat(Array(5).fill(compaction))).map((v) => v.kind), Array(25).fill("ok"));
});

test("maxTurns steps stop with max-turns; undefined or 0 means no limit", () => {
  const m = new RunMonitor(cfg({ stallSteps: 0 }), "edit", 2);
  assert.deepEqual(feed(m, [step, step]), [{ kind: "ok" }, { kind: "stop", reason: "max-turns" }]);
  for (const n of [undefined, 0]) {
    const u = new RunMonitor(cfg({ stallSteps: 0 }), "edit", n);
    assert.equal(feed(u, Array(50).fill(step)).every((v) => v.kind === "ok"), true);
  }
});

test("other events are ok", () => {
  const m = new RunMonitor(cfg(), "edit");
  assert.deepEqual(feed(m, [{ type: "text", delta: "x" }, { type: "idle" }, { type: "error", message: "m" }]).map((v) => v.kind), ["ok", "ok", "ok"]);
});

test("checkTime: idle counts from the latest event, hard from construction", () => {
  const m = new RunMonitor(cfg(), "edit", undefined, 1000);
  assert.deepEqual(m.checkTime(1000 + 9999), { kind: "ok" });
  assert.deepEqual(m.checkTime(1000 + 10000), { kind: "stop", reason: "idle" });
  m.observe({ type: "text", delta: "x" }, 1000 + 9000);
  assert.deepEqual(m.checkTime(1000 + 18999), { kind: "ok" });
  assert.deepEqual(m.checkTime(1000 + 19000), { kind: "stop", reason: "idle" });
  m.observe(step, 1000 + 99000);
  assert.deepEqual(m.checkTime(1000 + 100000), { kind: "stop", reason: "timeout" });
});

test("checkTime: timeouts off at 0", () => {
  const m = new RunMonitor(cfg({ idleTimeoutSeconds: 0, hardTimeoutSeconds: 0 }), "edit", undefined, 0);
  assert.deepEqual(m.checkTime(1e12), { kind: "ok" });
});
