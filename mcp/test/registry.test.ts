import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, readdirSync, readFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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
  assert.deepEqual(r.markRunningInterrupted().sort(), ["q", "r"]);
  const r2 = TaskRegistry.load(f);
  assert.equal(r2.get("r")?.status, "interrupted");
  assert.equal(r2.get("q")?.status, "interrupted");
  assert.equal(r2.get("r")?.finishedAt, 5000);
  assert.equal(r2.get("c")?.status, "completed");
  assert.deepEqual(r.markRunningInterrupted(), []);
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

// Several MCP servers (one per Claude Code window) share one tasks.json: two registries on one file, with fake pids.
const LIVE = new Set([111, 222]);
const open = (f: string, pid: number, now?: () => number) => TaskRegistry.load(f, { pid, isAlive: (p) => LIVE.has(p), ...(now ? { now } : {}) });

test("two servers on one file: neither write loses the other's records", () => {
  const f = tmpFile();
  const a = open(f, 111), b = open(f, 222);
  a.upsert(rec("a1"));
  b.upsert(rec("b1"));
  a.upsert(rec("a2"));
  assert.deepEqual(TaskRegistry.load(f).list().map((t) => t.id).sort(), ["a1", "a2", "b1"]);
  assert.deepEqual(a.list().map((t) => t.id).sort(), ["a1", "a2", "b1"]);
  assert.deepEqual(b.list().map((t) => t.id).sort(), ["a1", "a2", "b1"]);
  assert.equal(b.get("a1")?.owner, 111);
  assert.equal(a.get("b1")?.owner, 222);
});

test("a server sees another server's later changes, and keeps its own record objects", () => {
  const f = tmpFile();
  const a = open(f, 111), b = open(f, 222);
  const mine = rec("a1");
  a.upsert(mine);
  assert.equal(b.get("a1")?.status, "running");
  mine.status = "completed";
  mine.result = "done";
  a.upsert(mine);
  assert.equal(b.get("a1")?.status, "completed");
  assert.equal(b.get("a1")?.result, "done");
  b.upsert(rec("b1"));
  assert.equal(a.get("a1"), mine, "a's own record was replaced by a copy");
});

test("ownedByOtherLive: another live process's records only", () => {
  const f = tmpFile();
  const a = open(f, 111), b = open(f, 222);
  a.upsert(rec("a1"));
  assert.equal(b.ownedByOtherLive(b.get("a1")!), true);
  assert.equal(a.ownedByOtherLive(a.get("a1")!), false);
  assert.equal(b.ownedByOtherLive(rec("x", { owner: 999 })), false, "a dead owner");
  assert.equal(b.ownedByOtherLive(rec("x")), false, "no owner (older file)");
});

test("startup marks interrupted only tasks whose owner is gone; another live server's tasks are untouched", () => {
  const f = tmpFile();
  open(f, 111).upsert(rec("live", { status: "running" }));
  open(f, 333).upsert(rec("dead", { status: "running" })); // 333 is not alive
  const legacy = rec("legacy", { status: "queued" });
  const data = JSON.parse(readFileSync(f, "utf8"));
  data.tasks.push(legacy); // no owner: written by an older version
  writeFileSync(f, JSON.stringify(data));
  const b = open(f, 222, () => 7000);
  assert.deepEqual(b.markRunningInterrupted().sort(), ["dead", "legacy"]);
  const after = TaskRegistry.load(f);
  assert.equal(after.get("live")?.status, "running");
  assert.equal(after.get("live")?.owner, 111);
  assert.equal(after.get("dead")?.status, "interrupted");
  assert.equal(after.get("dead")?.finishedAt, 7000);
  assert.equal(after.get("legacy")?.status, "interrupted");
});

test("startup takes this process's own pid on a running record as an earlier life (pid reuse)", () => {
  const f = tmpFile();
  open(f, 111).upsert(rec("old", { status: "running" }));
  assert.deepEqual(open(f, 111).markRunningInterrupted(), ["old"]);
});

test("a stale lock file (crashed writer) is removed; a held one is waited for", () => {
  const f = tmpFile();
  const r = open(f, 111);
  r.upsert(rec("a"));
  const lock = `${f}.lock`;
  writeFileSync(lock, "999");
  const old = new Date(Date.now() - 60_000);
  utimesSync(lock, old, old);
  r.upsert(rec("b"));
  assert.ok(!existsSync(lock), "the stale lock was left");
  writeFileSync(lock, "999"); // fresh: held by a live writer until it goes stale
  const slow = TaskRegistry.load(f, { pid: 111, isAlive: () => true, staleLockMs: 300 });
  const t0 = Date.now();
  slow.upsert(rec("c"));
  assert.ok(Date.now() - t0 >= 250, `did not wait for the held lock (${Date.now() - t0} ms)`);
  assert.deepEqual(TaskRegistry.load(f).list().map((t) => t.id).sort(), ["a", "b", "c"]);
});

test("concurrent writers in separate processes lose no record", async () => {
  const f = tmpFile();
  mkdirSync(join(f, ".."), { recursive: true });
  const mod = fileURLToPath(new URL("../src/registry.ts", import.meta.url));
  const script = `const { TaskRegistry } = await import(${JSON.stringify(mod)});
    const r = TaskRegistry.load(process.argv[1]);
    for (let i = 0; i < 40; i++) r.upsert({ id: process.argv[2] + i, description: "d", agent: "a", cwd: "/w", mode: "read", status: "completed", createdAt: i, counters: { steps: 0, edits: 0, compactions: 0, nudges: 0 } });`;
  const run = (tag: string) => new Promise<void>((resolve, reject) => {
    const p = spawn(process.execPath, ["--input-type=module", "-e", script, f, tag], { stdio: "inherit" });
    p.on("exit", (c) => (c === 0 ? resolve() : reject(new Error(`writer ${tag} exited ${c}`))));
  });
  await Promise.all([run("x"), run("y"), run("z")]);
  assert.equal(TaskRegistry.load(f).list().length, 120);
});

test("load drops malformed records (no counters, unknown status) and keeps the good ones", () => {
  const f = tmpFile();
  mkdirSync(join(f, ".."), { recursive: true });
  const { counters: _c, ...noCounters } = rec("nocounters");
  writeFileSync(f, JSON.stringify({ tasks: [rec("good"), noCounters, rec("badstatus", { status: "weird" as never }),
    rec("badcounter", { counters: { steps: "1" } as never }), { id: "bare" }, null, "x", rec("badwt", { worktree: { path: 1 } as never })] }));
  const r = TaskRegistry.load(f);
  assert.deepEqual(r.list().map((t) => t.id), ["good"]);
});

test("old editorShell records map to shell: true is sandbox, false or absent is none", () => {
  const f = tmpFile();
  mkdirSync(join(f, ".."), { recursive: true });
  writeFileSync(f, JSON.stringify({ tasks: [
    { ...rec("a", { mode: "edit" }), editorShell: true },
    { ...rec("b", { mode: "edit" }), editorShell: false },
    rec("c", { mode: "edit" }),
    rec("d", { mode: "edit", shell: "allowlist" }),
  ] }));
  const r = TaskRegistry.load(f);
  assert.equal(r.get("a")?.shell, "sandbox");
  assert.equal(r.get("b")?.shell, "none");
  assert.equal(r.get("c")?.shell, "none");
  assert.equal(r.get("d")?.shell, "allowlist");
  assert.equal((r.get("a") as unknown as Record<string, unknown>).editorShell, undefined);
  assert.equal(r.get("c")?.mode, "edit");
});

test("a record with an unknown shell mode is dropped", () => {
  const f = tmpFile();
  mkdirSync(join(f, ".."), { recursive: true });
  writeFileSync(f, JSON.stringify({ tasks: [{ ...rec("a"), shell: "root" }, rec("b")] }));
  const r = TaskRegistry.load(f);
  assert.equal(r.get("a"), undefined);
  assert.ok(r.get("b"));
});
