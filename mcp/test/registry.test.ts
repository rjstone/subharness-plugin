import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TaskRegistry } from "../src/registry.ts";
import type { TaskRecord } from "../src/registry.ts";

const DAY = 24 * 3600 * 1000;
function rec(id: string, over: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id, description: "d", agent: "build", cwd: "/w", mode: "read", status: "running",
    createdAt: 1000, counters: { steps: 0, edits: 0, compactions: 0, nudges: 0 }, ...over,
  };
}
function tmpFile(): string {
  return join(mkdtempSync(join(tmpdir(), "reg-")), "sub", "tasks.json");
}

test("upsert then load returns the record; no temp files left", () => {
  const f = tmpFile();
  const r = TaskRegistry.load(f);
  r.upsert(rec("a", { result: "ok" }));
  const r2 = TaskRegistry.load(f);
  assert.equal(r2.get("a")?.result, "ok");
  assert.deepEqual(readdirSync(join(f, "..")), ["tasks.json"]);
});

test("list is newest first", () => {
  const r = TaskRegistry.load(tmpFile());
  r.upsert(rec("old", { createdAt: 1 }));
  r.upsert(rec("new", { createdAt: 5 }));
  assert.deepEqual(r.list().map((t) => t.id), ["new", "old"]);
});

test("corrupt file loads empty, is left in place until an upsert", () => {
  const f = tmpFile();
  TaskRegistry.load(f).upsert(rec("x"));
  writeFileSync(f, "{not json");
  const r = TaskRegistry.load(f);
  assert.deepEqual(r.list(), []);
  assert.equal(readFileSync(f, "utf8"), "{not json");
  r.upsert(rec("y"));
  assert.deepEqual(TaskRegistry.load(f).list().map((t) => t.id), ["y"]);
});

test("markRunningInterrupted handles running and queued and persists", () => {
  const f = tmpFile();
  const r = TaskRegistry.load(f, () => 5000);
  r.upsert(rec("r", { status: "running" }));
  r.upsert(rec("q", { status: "queued" }));
  r.upsert(rec("c", { status: "completed" }));
  assert.equal(r.markRunningInterrupted(), 2);
  const r2 = TaskRegistry.load(f);
  assert.equal(r2.get("r")?.status, "interrupted");
  assert.equal(r2.get("q")?.status, "interrupted");
  assert.equal(r2.get("r")?.finishedAt, 5000);
  assert.equal(r2.get("c")?.status, "completed");
  assert.equal(r.markRunningInterrupted(), 0);
});

test("prune removes old finished tasks only", () => {
  const now = 100 * DAY;
  const f = tmpFile();
  const r = TaskRegistry.load(f, () => now);
  r.upsert(rec("old", { status: "completed", finishedAt: now - 8 * DAY }));
  r.upsert(rec("recent", { status: "completed", finishedAt: now - 6 * DAY }));
  r.upsert(rec("run", { status: "running", createdAt: now - 20 * DAY }));
  r.upsert(rec("nofin", { status: "failed", createdAt: now - 9 * DAY }));
  assert.equal(r.prune(), 2);
  assert.deepEqual(r.list().map((t) => t.id).sort(), ["recent", "run"]);
  assert.deepEqual(TaskRegistry.load(f).list().map((t) => t.id).sort(), ["recent", "run"]);
  assert.equal(r.prune(), 0);
});
