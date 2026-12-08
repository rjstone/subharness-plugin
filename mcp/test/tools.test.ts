import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.ts";
import { loadConfig } from "../src/config.ts";
import { BackendUnavailable } from "../src/opencode.ts";
import { FakeBackend } from "./fake-backend.ts";
import { sessionRules } from "../src/agents.ts";
import type { SandboxStatus } from "../src/sandbox.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function setup(
  env: Record<string, string> = {}, prepare?: (stateDir: string) => void, progressMs?: number, stopGraceMs?: number,
  sandboxStatus: () => SandboxStatus = () => ({ state: "active" }),
) {
  const root = mkdtempSync(join(tmpdir(), "subharness-tools-"));
  const stateDir = join(root, "state");
  const project = join(root, "project");
  mkdirSync(project, { recursive: true });
  prepare?.(stateDir);
  const cfg = loadConfig({ SUBHARNESS_STATE_DIR: stateDir, ...env });
  const backend = new FakeBackend();
  const server = createServer({ cfg, backend, processCwd: project, progressMs, stopGraceMs, sandboxStatus });
  const client = new Client({ name: "test", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { content: { type: string; text: string }[]; isError?: boolean };
    return { text: r.content.map((c) => c.text).join("\n"), isError: r.isError === true };
  };
  const close = async () => {
    await client.close();
    await server.close();
    rmSync(root, { recursive: true, force: true });
  };
  return { root, stateDir, project, backend, client, call, close };
}

const taskId = (text: string) => /task_id: ([A-Za-z0-9_-]+)/.exec(text)?.[1];

test("tools are listed", async () => {
  const t = await setup();
  try {
    const { tools } = await t.client.listTools();
    assert.deepEqual(tools.map((x) => x.name).sort(), ["agent", "config", "list", "models", "send_message", "stop", "wait"]);
  } finally {
    await t.close();
  }
});

test("agent in the foreground returns the report and status completed", async () => {
  const t = await setup();
  try {
    const r = await t.call("agent", { prompt: "look around", description: "explore" });
    assert.equal(r.isError, false, r.text);
    assert.match(r.text, /the report/);
    assert.match(r.text, /status: completed/);
    assert.match(r.text, /steps 2/);
    assert.equal(t.backend.prompts[0].agent, "subharness-reader");
    assert.equal(t.backend.sessions[0].cwd, t.project);
  } finally {
    await t.close();
  }
});

test("a slow agent moves to the background after the foreground limit; wait returns the report", async () => {
  const t = await setup({ SUBHARNESS_FOREGROUND_SECONDS: "1" });
  try {
    t.backend.delayMs = 3000;
    const started = Date.now();
    const r = await t.call("agent", { prompt: "slow", description: "slow task" });
    assert.ok(Date.now() - started < 2500);
    assert.match(r.text, /Moved to the background; call wait with this task_id\./);
    assert.match(r.text, /status: running/);
    const id = taskId(r.text)!;
    let w = await t.call("wait", { task_id: id, timeout_seconds: 60 }); // capped at 1 s
    for (let i = 0; i < 5 && !/status: completed/.test(w.text); i++) w = await t.call("wait", { task_id: id });
    assert.match(w.text, /the report/);
    assert.match(w.text, /status: completed/);
  } finally {
    await t.close();
  }
});

test("run_in_background returns a task id at once and list shows it", async () => {
  const t = await setup();
  try {
    t.backend.delayMs = 500;
    const r = await t.call("agent", { prompt: "bg", description: "background task", run_in_background: true });
    const id = taskId(r.text)!;
    assert.ok(id);
    assert.match(r.text, /status: running/);
    const l = await t.call("list");
    assert.match(l.text, new RegExp(`${id}.*status: running`));
    assert.match(l.text, /background task/);
    assert.match(l.text, /subharness-reader/);
    await t.call("wait", { task_id: id });
  } finally {
    await t.close();
  }
});

test("worktree isolation needs a git work tree; a read-only agent works in the same dir", async () => {
  const t = await setup();
  try {
    const bad = await t.call("agent", { prompt: "edit", description: "edit", role: "editor", worktree: true, cwd: t.project });
    assert.equal(bad.isError, true);
    assert.match(bad.text, /git work tree/);
    assert.equal(t.backend.sessions.length, 0);
    const ok = await t.call("agent", { prompt: "read", description: "read", cwd: t.project });
    assert.equal(ok.isError, false, ok.text);
    assert.match(ok.text, /status: completed/);
  } finally {
    await t.close();
  }
});

test("the editor without isolation or worktree is refused", async () => {
  const t = await setup();
  try {
    const r = await t.call("agent", { prompt: "x", description: "x", subagent_type: "subharness-editor" });
    assert.equal(r.isError, true);
    assert.match(r.text, /worktree: true/);
    assert.equal(t.backend.sessions.length, 0);
  } finally {
    await t.close();
  }
});

test("v0.1 runs only the plugin agents: opencode's own types are refused with or without isolation, the reader without", async () => {
  const t = await setup();
  try {
    const git = (...a: string[]) => execFileSync("git", ["-C", t.project, ...a], { stdio: "pipe" });
    git("init", "-q");
    writeFileSync(join(t.project, "a.txt"), "a\n");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
    for (const type of ["build", "general", "explore", "plan", "my-agent"]) {
      for (const isolation of [undefined, true]) {
        const r = await t.call("agent", { prompt: "x", description: "x", subagent_type: type, cwd: t.project, ...(isolation ? { worktree: isolation } : {}) });
        assert.equal(r.isError, true, `${type} ${isolation}`);
        assert.match(r.text, /not available.*subharness-reader.*subharness-editor/s, r.text);
      }
    }
    // The reader ignores isolation (as it ignores worktree): it runs read-only in the project, with no worktree.
    const r = await t.call("agent", { prompt: "x", description: "x", subagent_type: "subharness-reader", worktree: true, cwd: t.project });
    assert.equal(r.isError, false, r.text);
    assert.equal(t.backend.sessions[0].cwd, t.project);
    assert.doesNotMatch(git("worktree", "list").toString(), /\.subharness/);
  } finally {
    await t.close();
  }
});

test("worktree isolation in a git repo runs the editor in the worktree and lists changed files", async () => {
  const t = await setup();
  try {
    const git = (...a: string[]) => execFileSync("git", ["-C", t.project, ...a], { stdio: "pipe" });
    git("init", "-q");
    writeFileSync(join(t.project, "a.txt"), "a\n");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
    const r = await t.call("agent", { prompt: "edit", description: "edit", role: "editor", worktree: true, cwd: t.project });
    assert.equal(r.isError, false, r.text);
    assert.equal(t.backend.prompts[0].agent, "subharness-editor");
    const wt = t.backend.sessions[0].cwd;
    assert.ok(wt.startsWith(join(realpathSync(t.project), ".subharness", "worktrees")), wt);
    assert.match(r.text, /worktree .* \(subharness\//);
    assert.match(r.text, /No files changed/);
    const stored = JSON.parse(readFileSync(join(t.stateDir, "tasks.json"), "utf8")).tasks[0];
    assert.ok(stored.worktree.gitDir.startsWith(realpathSync(join(t.project, ".git", "worktrees"))), stored.worktree.gitDir);
  } finally {
    await t.close();
  }
});

test("an explicit cwd that does not exist is an error", async () => {
  const t = await setup();
  try {
    const r = await t.call("agent", { prompt: "x", description: "x", cwd: join(t.root, "missing") });
    assert.equal(r.isError, true);
    assert.match(r.text, /does not exist/);
  } finally {
    await t.close();
  }
});

test("a project directory of `/` or the home directory is refused unless SUBHARNESS_ALLOW_BROAD_DIR=true", async () => {
  const t = await setup();
  try {
    for (const cwd of ["/", homedir()]) {
      const r = await t.call("agent", { prompt: "x", description: "x", cwd });
      assert.equal(r.isError, true, cwd);
      assert.match(r.text, /too broad/, cwd);
    }
    assert.equal(t.backend.sessions.length, 0);
  } finally {
    await t.close();
  }
  const ok = await setup({ SUBHARNESS_ALLOW_BROAD_DIR: "true" });
  try {
    const r = await ok.call("agent", { prompt: "x", description: "x", cwd: homedir() });
    assert.equal(r.isError, false, r.text);
    assert.equal(ok.backend.sessions[0].cwd, homedir());
  } finally {
    await ok.close();
  }
});

test("a running task from an earlier server is interrupted; send_message resumes the same session", async () => {
  const t = await setup({}, (stateDir) => {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, "tasks.json"), JSON.stringify({ tasks: [{
      id: "ses_old", description: "old task", agent: "subharness-reader", cwd: tmpdir(), mode: "read",
      status: "running", createdAt: Date.now() - 1000, counters: { steps: 3, edits: 0, compactions: 0, nudges: 0 },
    }] }));
  });
  try {
    const l = await t.call("list");
    assert.match(l.text, /ses_old.*status: interrupted/);
    const r = await t.call("send_message", { task_id: "ses_old", message: "carry on" });
    assert.equal(r.isError, false, r.text);
    assert.deepEqual(t.backend.prompts.map((p) => [p.id, p.text]), [["ses_old", "carry on"]]);
    assert.match(r.text, /status: completed/);
    assert.match(r.text, /steps 5/);
  } finally {
    await t.close();
  }
});

test("another window's live server owns its tasks: startup leaves them running; send_message and stop refuse them", async () => {
  const dead = spawnSync(process.execPath, ["-e", "0"]).pid!; // has exited: its tasks are orphans
  const task = (id: string, owner: number) => ({
    id, description: id, agent: "subharness-reader", cwd: tmpdir(), mode: "read", status: "running",
    createdAt: Date.now() - 1000, counters: { steps: 1, edits: 0, compactions: 0, nudges: 0 }, owner, updatedAt: Date.now() - 1000,
  });
  const t = await setup({}, (stateDir) => {
    mkdirSync(stateDir, { recursive: true });
    // process.ppid stands for the other window's server: a different process that is alive during the test
    writeFileSync(join(stateDir, "tasks.json"), JSON.stringify({ tasks: [task("ses_other", process.ppid), task("ses_orphan", dead)] }));
  });
  try {
    const l = await t.call("list");
    assert.match(l.text, /ses_other.*status: running/);
    assert.match(l.text, /ses_orphan.*status: interrupted/);
    const s = await t.call("send_message", { task_id: "ses_other", message: "carry on" });
    assert.equal(s.isError, true, s.text);
    assert.match(s.text, /another Claude Code window/);
    const st = await t.call("stop", { task_id: "ses_other" });
    assert.equal(st.isError, true, st.text);
    assert.match(st.text, /another Claude Code window/);
    assert.equal(t.backend.prompts.length, 0);
    const w = await t.call("wait", { task_id: "ses_other", timeout_seconds: 1 });
    assert.match(w.text, /ses_other.*status: running/);
    const o = await t.call("send_message", { task_id: "ses_orphan", message: "carry on" });
    assert.equal(o.isError, false, o.text);
    assert.deepEqual(t.backend.prompts.map((p) => p.id), ["ses_orphan"]);
    const disk = JSON.parse(readFileSync(join(t.stateDir, "tasks.json"), "utf8")).tasks;
    assert.equal(disk.find((x: { id: string }) => x.id === "ses_other").status, "running", "the other server's task was changed on disk");
    assert.equal(disk.find((x: { id: string }) => x.id === "ses_orphan").owner, process.pid);
  } finally {
    await t.close();
  }
});

test("wait follows a task another window runs, through the shared task list, until it ends or the wait times out", async () => {
  const t = await setup({}, (stateDir) => {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, "tasks.json"), JSON.stringify({ tasks: [{
      id: "ses_other", description: "elsewhere", agent: "subharness-reader", cwd: tmpdir(), mode: "read", status: "running",
      createdAt: Date.now() - 1000, counters: { steps: 1, edits: 0, compactions: 0, nudges: 0 }, owner: process.ppid, updatedAt: Date.now() - 1000,
    }] }));
  });
  try {
    let started = Date.now();
    const still = await t.call("wait", { task_id: "ses_other", timeout_seconds: 1 });
    assert.ok(Date.now() - started >= 900, "wait must not return at once");
    assert.match(still.text, /status: running/);
    started = Date.now();
    const pending = t.call("wait", { task_id: "ses_other", timeout_seconds: 10 });
    await sleep(300);
    const file = join(t.stateDir, "tasks.json");
    const data = JSON.parse(readFileSync(file, "utf8"));
    const rec = data.tasks.find((x: { id: string }) => x.id === "ses_other");
    Object.assign(rec, { status: "completed", result: "done elsewhere", finishedAt: Date.now(), updatedAt: Date.now() });
    writeFileSync(file, JSON.stringify(data));
    const w = await pending;
    assert.ok(Date.now() - started < 5000);
    assert.match(w.text, /done elsewhere/);
    assert.match(w.text, /status: completed/);
  } finally {
    await t.close();
  }
});

test("a session that can't be created removes the worktree and branch made for it", async () => {
  const t = await setup();
  try {
    const git = (...a: string[]) => execFileSync("git", ["-C", t.project, ...a], { stdio: "pipe" }).toString();
    git("init", "-q");
    writeFileSync(join(t.project, "a.txt"), "a\n");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
    t.backend.createError = new Error("session refused");
    const r = await t.call("agent", { prompt: "x", description: "x", role: "editor", worktree: true, cwd: t.project });
    assert.equal(r.isError, true);
    assert.match(r.text, /session refused/);
    assert.deepEqual(existsSync(join(t.stateDir, "worktrees")) ? readdirSync(join(t.stateDir, "worktrees")) : [], []);
    assert.doesNotMatch(git("branch", "--list", "subharness/*"), /subharness\//);
    assert.doesNotMatch(git("worktree", "list"), /worktrees/);
  } finally {
    await t.close();
  }
});

test("an unknown opencode session is adopted read-only by wait and send_message, unless it worked in a subharness worktree", async () => {
  const t = await setup();
  try {
    // sessions this server's registry does not know (for example pruned after 7 days)
    t.backend.sessions.push({ id: "ses_old1", cwd: t.project, title: "old read" });
    t.backend.sessions.push({ id: "ses_old2", cwd: join(t.stateDir, "worktrees", "wabc123"), title: "old edit" });
    t.backend.sessions.push({ id: "ses_old3", cwd: join(t.stateDir, "worktrees", "wdef456", "sub"), title: "old edit" });
    t.backend.sessions.push({ id: "ses_old4", cwd: join(t.project, ".subharness", "worktrees", "wfed789", "sub"), title: "old edit" });
    const w = await t.call("wait", { task_id: "ses_old1" });
    assert.equal(w.isError, false, w.text);
    assert.match(w.text, /Adopted/);
    const m = await t.call("send_message", { task_id: "ses_old1", message: "more" });
    assert.equal(m.isError, false, m.text);
    assert.equal(t.backend.prompts.at(-1)?.agent, "subharness-reader");
    for (const id of ["ses_old2", "ses_old3", "ses_old4"]) {
      for (const [tool, args] of [["wait", { task_id: id }], ["send_message", { task_id: id, message: "go on" }]] as const) {
        const r = await t.call(tool, args);
        assert.equal(r.isError, true, `${tool} ${id}`);
        assert.match(r.text, /editing task whose record expired; start a new task/, `${tool} ${id}`);
      }
    }
    assert.equal(t.backend.prompts.filter((p) => p.id !== "ses_old1").length, 0);
    assert.doesNotMatch((await t.call("list")).text, /ses_old2|ses_old3/);
  } finally {
    await t.close();
  }
});

test("an adopted session gets its session rules cleared before it runs; if that fails, it is not adopted", async () => {
  const t = await setup();
  try {
    t.backend.sessions.push({ id: "ses_a1", cwd: t.project, title: "old" });
    t.backend.sessions.push({ id: "ses_a2", cwd: t.project, title: "old" });
    const m = await t.call("send_message", { task_id: "ses_a1", message: "more" });
    assert.equal(m.isError, false, m.text);
    assert.deepEqual(t.backend.permissionUpdates.map((u) => [u.id, u.permissions, u.promptsBefore]), [["ses_a1", [], 0]]);
    const w = await t.call("wait", { task_id: "ses_a2" });
    assert.equal(w.isError, false, w.text);
    assert.deepEqual(t.backend.permissionUpdates.at(-1)?.permissions, []);
    assert.equal(t.backend.permissionUpdates.at(-1)?.id, "ses_a2");
    t.backend.sessions.push({ id: "ses_a3", cwd: t.project, title: "old" });
    t.backend.permissionsError = new Error("opencode PATCH /api/session/ses_a3 -> HTTP 500");
    for (const [tool, args] of [["wait", { task_id: "ses_a3" }], ["send_message", { task_id: "ses_a3", message: "go" }]] as const) {
      const r = await t.call(tool, args);
      assert.equal(r.isError, true, `${tool}: ${r.text}`);
      assert.match(r.text, /could not clear its session rules/, tool);
    }
    assert.equal(t.backend.prompts.filter((p) => p.id === "ses_a3").length, 0);
    assert.doesNotMatch((await t.call("list")).text, /ses_a3/);
  } finally {
    await t.close();
  }
});

test("an expired editing session is refused whether the state dir or the session names it through a symlink", async () => {
  const outer = mkdtempSync(join(tmpdir(), "subharness-link-"));
  const realState = join(outer, "real-state");
  mkdirSync(realState, { recursive: true });
  const linkState = join(outer, "link-state");
  symlinkSync(realState, linkState);
  try {
    // the configured state dir is the link; opencode reports the real path of a worktree that is gone
    const t = await setup({ SUBHARNESS_STATE_DIR: linkState });
    try {
      t.backend.sessions.push({ id: "ses_l1", cwd: join(realState, "worktrees", "wgone1"), title: "old edit" });
      const r = await t.call("send_message", { task_id: "ses_l1", message: "go on" });
      assert.equal(r.isError, true, r.text);
      assert.match(r.text, /editing task whose record expired/);
    } finally {
      await t.close();
    }
    // the configured state dir is the real path; the session was made through the link
    const u = await setup({ SUBHARNESS_STATE_DIR: realState });
    try {
      u.backend.sessions.push({ id: "ses_l2", cwd: join(linkState, "worktrees", "wgone2"), title: "old edit" });
      const r = await u.call("wait", { task_id: "ses_l2" });
      assert.equal(r.isError, true, r.text);
      assert.match(r.text, /editing task whose record expired/);
      assert.equal(u.backend.prompts.length, 0);
    } finally {
      await u.close();
    }
  } finally {
    rmSync(outer, { recursive: true, force: true });
  }
});

test("wait stops following a task whose window's server has died and reports it interrupted, as a restart would", async () => {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  const t = await setup({}, (stateDir) => {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, "tasks.json"), JSON.stringify({ tasks: [{
      id: "ses_gone", description: "elsewhere", agent: "subharness-reader", cwd: tmpdir(), mode: "read", status: "running",
      createdAt: Date.now() - 1000, counters: { steps: 1, edits: 0, compactions: 0, nudges: 0 }, owner: child.pid, updatedAt: Date.now() - 1000,
    }] }));
  });
  try {
    const started = Date.now();
    const pending = t.call("wait", { task_id: "ses_gone", timeout_seconds: 20 });
    await sleep(300);
    const exited = new Promise((r) => child.once("exit", r));
    child.kill("SIGKILL");
    await exited;
    const w = await pending;
    assert.ok(Date.now() - started < 5000, "wait kept polling a dead window's task");
    assert.match(w.text, /status: interrupted/);
    assert.match(w.text, /no longer running/);
    const disk = JSON.parse(readFileSync(join(t.stateDir, "tasks.json"), "utf8")).tasks;
    const rec = disk.find((x: { id: string }) => x.id === "ses_gone");
    assert.equal(rec.status, "interrupted");
    assert.equal(rec.owner, process.pid);
    assert.equal(typeof rec.finishedAt, "number");
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await t.close();
  }
});

test("invalid task ids are refused", async () => {
  const t = await setup();
  try {
    for (const [tool, args] of [["send_message", { task_id: "../x", message: "m" }], ["wait", { task_id: "a b" }], ["stop", { task_id: "x/y" }]] as const) {
      const r = await t.call(tool, args);
      assert.equal(r.isError, true, tool);
      assert.match(r.text, /invalid task id/);
    }
    assert.equal(t.backend.prompts.length, 0);
  } finally {
    await t.close();
  }
});

test("an unavailable backend gives an error naming SUBHARNESS_OPENCODE_BIN; list still works", async () => {
  const t = await setup();
  try {
    t.backend.startError = new BackendUnavailable("opencode could not be started");
    const r = await t.call("agent", { prompt: "x", description: "x" });
    assert.equal(r.isError, true);
    assert.match(r.text, /SUBHARNESS_OPENCODE_BIN/);
    const l = await t.call("list");
    assert.equal(l.isError, false);
    assert.match(l.text, /No tasks/);
  } finally {
    await t.close();
  }
});

test("a provider error fails the task with its message", async () => {
  const t = await setup();
  try {
    t.backend.failWith = "provider.free-limit (429): free limit reached";
    const r = await t.call("agent", { prompt: "x", description: "x" });
    assert.match(r.text, /status: failed/);
    assert.match(r.text, /free limit reached/);
  } finally {
    await t.close();
  }
});

test("the fifth task with SUBHARNESS_MAX_TASKS=4 is queued", async () => {
  const t = await setup({ SUBHARNESS_MAX_TASKS: "4" });
  try {
    t.backend.delayMs = 800;
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await t.call("agent", { prompt: `p${i}`, description: `task ${i}`, run_in_background: true });
      ids.push(taskId(r.text)!);
    }
    const l = await t.call("list");
    assert.match(l.text, new RegExp(`${ids[4]}.*status: queued`));
    assert.equal((l.text.match(/status: running/g) ?? []).length, 4);
    const w = await t.call("wait", { task_id: ids });
    assert.equal((w.text.match(/status: completed/g) ?? []).length, 5);
  } finally {
    await t.close();
  }
});

test("stop interrupts a running task and returns the partial text", async () => {
  const t = await setup();
  try {
    t.backend.delayMs = 5000;
    const r = await t.call("agent", { prompt: "long", description: "long", run_in_background: true });
    const id = taskId(r.text)!;
    await sleep(50);
    const s = await t.call("stop", { task_id: id });
    assert.deepEqual(t.backend.interrupts, [id]);
    assert.match(s.text, /partial answer/);
    assert.match(s.text, /status: stopped/);
  } finally {
    await t.close();
  }
});

test("an idle-timeout stop does not wait for an opencode that stopped answering", async () => {
  const t = await setup({ SUBHARNESS_IDLE_TIMEOUT: "1" }, undefined, undefined, 300);
  try {
    t.backend.delayMs = 60_000; // the turn never finishes and emits nothing
    t.backend.interruptHangs = true; // nor does opencode answer the interrupt
    t.backend.lastReplyHangs = true; // or the reply read
    const r = await t.call("agent", { prompt: "x", description: "idle", run_in_background: true });
    const id = taskId(r.text)!;
    const started = Date.now();
    let w = await t.call("wait", { task_id: id });
    for (let i = 0; i < 8 && !/status: stopped/.test(w.text); i++) w = await t.call("wait", { task_id: id });
    assert.ok(Date.now() - started < 3200, `stopped within the idle limit plus one grace (${Date.now() - started} ms)`);
    assert.match(w.text, /status: stopped/);
    assert.match(w.text, /run guard: idle/);
  } finally {
    t.backend.releaseInterrupts();
    t.backend.lastReplyHangs = false;
    await t.close();
  }
});

test("a guard stop with a hung interrupt ends within one grace, not two", async () => {
  const t = await setup({ SUBHARNESS_IDLE_TIMEOUT: "1" }, undefined, undefined, 2000);
  try {
    t.backend.delayMs = 60_000;
    t.backend.interruptHangs = true;
    t.backend.lastReplyHangs = true;
    const r = await t.call("agent", { prompt: "x", description: "idle", run_in_background: true });
    const id = taskId(r.text)!;
    const started = Date.now();
    let w = await t.call("wait", { task_id: id });
    for (let i = 0; i < 8 && !/status: stopped/.test(w.text); i++) w = await t.call("wait", { task_id: id });
    // idle verdict by about 2 s (tick granularity) + one 2 s grace; two graces would be 5 s or more
    assert.ok(Date.now() - started < 4600, `one grace after the verdict (${Date.now() - started} ms)`);
    assert.match(w.text, /run guard: idle/);
  } finally {
    t.backend.releaseInterrupts();
    t.backend.lastReplyHangs = false;
    await t.close();
  }
});

test("send_message waits for an interrupt a guard stop abandoned before it sends the new turn", async () => {
  const t = await setup({ SUBHARNESS_IDLE_TIMEOUT: "1" }, undefined, undefined, 300);
  try {
    t.backend.delayMs = 60_000;
    t.backend.interruptHangs = true;
    const r = await t.call("agent", { prompt: "x", description: "idle", run_in_background: true });
    const id = taskId(r.text)!;
    let w = await t.call("wait", { task_id: id });
    for (let i = 0; i < 8 && !/status: stopped/.test(w.text); i++) w = await t.call("wait", { task_id: id });
    assert.match(w.text, /run guard: idle/);
    t.backend.delayMs = 0;
    const sent = t.call("send_message", { task_id: id, message: "again" });
    await sleep(300);
    assert.equal(t.backend.prompts.length, 1, "the new prompt must wait for the abandoned interrupt");
    t.backend.interruptHangs = false;
    t.backend.releaseInterrupts();
    const done = await sent;
    assert.equal(t.backend.prompts.length, 2);
    assert.match(done.text, /status: completed/);
  } finally {
    t.backend.releaseInterrupts();
    await t.close();
  }
});

test("send_message stops waiting for an abandoned interrupt after the HTTP timeout", async () => {
  const t = await setup({ SUBHARNESS_IDLE_TIMEOUT: "1", SUBHARNESS_HTTP_TIMEOUT_MS: "400" }, undefined, undefined, 300);
  try {
    t.backend.delayMs = 60_000;
    t.backend.interruptHangs = true;
    const r = await t.call("agent", { prompt: "x", description: "idle", run_in_background: true });
    const id = taskId(r.text)!;
    let w = await t.call("wait", { task_id: id });
    for (let i = 0; i < 8 && !/status: stopped/.test(w.text); i++) w = await t.call("wait", { task_id: id });
    t.backend.delayMs = 0;
    const sent = await t.call("send_message", { task_id: id, message: "again", run_in_background: true });
    assert.match(sent.text, /status: (queued|running)/, "a background send_message returns at once");
    await sleep(100);
    assert.equal(t.backend.prompts.length, 1);
    await t.call("wait", { task_id: id });
    assert.equal(t.backend.prompts.length, 2, "sent after the bound although the interrupt never settled");
  } finally {
    t.backend.releaseInterrupts();
    await t.close();
  }
});

test("send_message waits for the interrupt of a caller stop that was given up on", async () => {
  const t = await setup({ SUBHARNESS_HTTP_TIMEOUT_MS: "1500" }, undefined, undefined, 300);
  try {
    t.backend.delayMs = 60_000;
    t.backend.interruptHangs = true;
    const r = await t.call("agent", { prompt: "x", description: "hung", run_in_background: true });
    const id = taskId(r.text)!;
    await sleep(50);
    const s = await t.call("stop", { task_id: id });
    assert.match(s.text, /did not settle/);
    t.backend.delayMs = 0;
    const sent = await t.call("send_message", { task_id: id, message: "again", run_in_background: true });
    assert.match(sent.text, /status: (queued|running)/);
    await sleep(300);
    assert.equal(t.backend.prompts.length, 1, "the new prompt waits for the stop's interrupt");
    t.backend.interruptHangs = false;
    t.backend.releaseInterrupts();
    const w = await t.call("wait", { task_id: id });
    assert.equal(t.backend.prompts.length, 2);
    assert.match(w.text, /status: completed/);
  } finally {
    t.backend.releaseInterrupts();
    await t.close();
  }
});

test("a send_message waiting for an abandoned interrupt can be stopped while queued", async () => {
  const t = await setup({ SUBHARNESS_IDLE_TIMEOUT: "1" }, undefined, undefined, 300);
  try {
    t.backend.delayMs = 60_000;
    t.backend.interruptHangs = true;
    const r = await t.call("agent", { prompt: "x", description: "idle", run_in_background: true });
    const id = taskId(r.text)!;
    let w = await t.call("wait", { task_id: id });
    for (let i = 0; i < 8 && !/status: stopped/.test(w.text); i++) w = await t.call("wait", { task_id: id });
    const sent = await t.call("send_message", { task_id: id, message: "again", run_in_background: true });
    assert.match(sent.text, /status: queued/);
    const s = await t.call("stop", { task_id: id });
    assert.doesNotMatch(s.text, /not running/);
    assert.equal(t.backend.prompts.length, 1);
    t.backend.interruptHangs = false;
    t.backend.releaseInterrupts();
    await sleep(400);
    assert.equal(t.backend.prompts.length, 1, "a run stopped while queued sends no prompt");
    assert.match((await t.call("wait", { task_id: id })).text, /status: stopped/);
  } finally {
    t.backend.releaseInterrupts();
    await t.close();
  }
});

test("a stale idle before a nudge prompt's own turn starts is ignored", async () => {
  const t = await setup({ SUBHARNESS_STALL_STEPS: "3", SUBHARNESS_IDLE_TIMEOUT: "2" }, undefined, undefined, 300);
  try {
    const git = (...a: string[]) => execFileSync("git", ["-C", t.project, ...a], { stdio: "pipe" });
    git("init", "-q");
    writeFileSync(join(t.project, "a.txt"), "a\n");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
    t.backend.stepEveryMs = 20;
    t.backend.stepLimit = 3;
    t.backend.staleIdleOnPrompt = true;
    t.backend.staleIdleMinPrompt = 2; // only the nudge prompt gets a stale idle
    const r = await t.call("agent", { prompt: "x", description: "nudge", subagent_type: "subharness-editor", worktree: true, cwd: t.project, run_in_background: true });
    const id = taskId(r.text)!;
    let w = await t.call("wait", { task_id: id });
    for (let i = 0; i < 8 && /status: (running|queued)/.test(w.text); i++) w = await t.call("wait", { task_id: id });
    assert.ok(t.backend.prompts.length >= 2, "a nudge was sent");
    assert.doesNotMatch(w.text, /status: completed/, "the stale idle did not end the run");
  } finally {
    await t.close();
  }
});

test("a timed-out nudge interrupt does not empty the report of a later guard stop", async () => {
  const t = await setup({ SUBHARNESS_IDLE_TIMEOUT: "1", SUBHARNESS_STALL_STEPS: "3" }, undefined, undefined, 300);
  try {
    const git = (...a: string[]) => execFileSync("git", ["-C", t.project, ...a], { stdio: "pipe" });
    git("init", "-q");
    writeFileSync(join(t.project, "a.txt"), "a\n");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
    t.backend.stepEveryMs = 20;
    t.backend.stepLimit = 3;
    t.backend.interruptHangs = true; // the nudge interrupt times out
    t.backend.reply = "the report";
    const r = await t.call("agent", { prompt: "x", description: "nudge", subagent_type: "subharness-editor", worktree: true, cwd: t.project, run_in_background: true });
    const id = taskId(r.text)!;
    await sleep(500);
    t.backend.interruptHangs = false; // the later guard stop's interrupt answers
    t.backend.releaseInterrupts();
    let w = await t.call("wait", { task_id: id });
    for (let i = 0; i < 8 && !/status: stopped/.test(w.text); i++) w = await t.call("wait", { task_id: id });
    assert.match(w.text, /run guard/);
    assert.match(w.text, /partial answer/);
  } finally {
    t.backend.releaseInterrupts();
    await t.close();
  }
});

test("a stale idle before the run's own turn starts is ignored", async () => {
  const t = await setup();
  try {
    t.backend.staleIdleOnPrompt = true;
    t.backend.delayMs = 100;
    const r = await t.call("agent", { prompt: "x", description: "stale" });
    assert.match(r.text, /status: completed/);
    assert.match(r.text, /the report/);
    assert.match(r.text, /steps 2/);
  } finally {
    await t.close();
  }
});

test("a turn that ends idle with no text and no steps fails instead of completing", async () => {
  const t = await setup();
  try {
    t.backend.steps = 0;
    const r = await t.call("agent", { prompt: "x", description: "empty" });
    assert.match(r.text, /status: failed/);
    assert.match(r.text, /the turn ended without an answer; it may have been interrupted/);
  } finally {
    await t.close();
  }
});

test("a stall nudge with a hung interrupt does not block the idle guard", async () => {
  const t = await setup({ SUBHARNESS_IDLE_TIMEOUT: "1", SUBHARNESS_STALL_STEPS: "3" }, undefined, undefined, 300);
  try {
    const git = (...a: string[]) => execFileSync("git", ["-C", t.project, ...a], { stdio: "pipe" });
    git("init", "-q");
    writeFileSync(join(t.project, "a.txt"), "a\n");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
    t.backend.stepEveryMs = 20;
    t.backend.stepLimit = 3; // three steps without an edit: a stall nudge, then silence
    t.backend.interruptHangs = true;
    t.backend.lastReplyHangs = true;
    const r = await t.call("agent", { prompt: "x", description: "nudge", subagent_type: "subharness-editor", worktree: true, cwd: t.project, run_in_background: true });
    const id = taskId(r.text)!;
    const started = Date.now();
    let w = await t.call("wait", { task_id: id });
    for (let i = 0; i < 8 && !/status: stopped/.test(w.text); i++) w = await t.call("wait", { task_id: id });
    assert.ok(Date.now() - started < 3200, `stopped within the idle limit plus one grace (${Date.now() - started} ms)`);
    assert.match(w.text, /run guard: idle/);
  } finally {
    t.backend.releaseInterrupts();
    t.backend.lastReplyHangs = false;
    await t.close();
  }
});

test("stop gives up waiting for a run that does not settle: the task is stopped and its slot freed exactly once", async () => {
  const t = await setup({ SUBHARNESS_MAX_TASKS: "1" }, undefined, undefined, 300);
  try {
    t.backend.delayMs = 60_000;
    t.backend.interruptHangs = true;
    const r = await t.call("agent", { prompt: "long", description: "hung", run_in_background: true });
    const id = taskId(r.text)!;
    await sleep(50);
    const started = Date.now();
    const s = await t.call("stop", { task_id: id });
    assert.ok(Date.now() - started < 3000, "stop must not wait for the run");
    assert.match(s.text, /status: stopped/);
    assert.match(s.text, /did not settle within 0\.3 s/);
    // the slot is free: a new task runs at once
    t.backend.interruptHangs = false;
    t.backend.delayMs = 400;
    const a = await t.call("agent", { prompt: "a", description: "a", run_in_background: true });
    assert.match(a.text, /status: running/);
    // the old run settles now; it must neither free a second slot nor rewrite the stopped record
    t.backend.releaseInterrupts();
    await sleep(100);
    const b = await t.call("agent", { prompt: "b", description: "b", run_in_background: true });
    assert.match((await t.call("list")).text, new RegExp(`${taskId(b.text)}.*status: queued`));
    const w = await t.call("wait", { task_id: id });
    assert.match(w.text, /did not settle within 0\.3 s/);
    await t.call("wait", { task_id: [taskId(a.text)!, taskId(b.text)!] });
  } finally {
    await t.close();
  }
});

test("a loose model name is resolved before prompting", async () => {
  const t = await setup();
  try {
    const r = await t.call("agent", { prompt: "x", description: "x", model: "opus 5.5#high" });
    assert.equal(r.isError, false, r.text);
    assert.equal(t.backend.prompts[0].model, "anthropic/claude-opus-5-5#high");
    const bad = await t.call("agent", { prompt: "x", description: "x", model: "nothing 9" });
    assert.equal(bad.isError, true);
    assert.match(bad.text, /models tool/);
    const m = await t.call("models", { filter: "kimi" });
    assert.match(m.text, /opencode\/kimi-k3-free/);
    assert.doesNotMatch(m.text, /opus/);
  } finally {
    await t.close();
  }
});

test("shared mode without the plugin agents refuses instead of falling back", async () => {
  const t = await setup({ SUBHARNESS_SERVER: "shared" });
  try {
    t.backend.agentList = ["build", "general"];
    const r = await t.call("agent", { prompt: "x", description: "x" });
    assert.equal(r.isError, true);
    assert.match(r.text, /SUBHARNESS_SERVER=private/);
    assert.equal(t.backend.prompts.length, 0);
  } finally {
    await t.close();
  }
});

test("a nudge prompts the same session; past the nudge budget the guard stops the task", async () => {
  const t = await setup({ SUBHARNESS_READ_STEPS: "2", SUBHARNESS_MAX_NUDGES: "1" });
  try {
    t.backend.steps = 3;
    const r = await t.call("agent", { prompt: "read a lot", description: "reader" });
    const ids = new Set(t.backend.prompts.map((p) => p.id));
    assert.equal(ids.size, 1);
    assert.deepEqual(t.backend.prompts.map((p) => p.text), ["read a lot", "You have read enough. Answer now from what you have."]);
    assert.match(r.text, /status: stopped/);
    assert.match(r.text, /over-budget/);
    assert.match(r.text, /nudges 1/);
  } finally {
    await t.close();
  }
});

test("foreground calls send progress notifications when asked", async () => {
  const t = await setup({}, undefined, 100);
  try {
    t.backend.delayMs = 450;
    const seen: unknown[] = [];
    const r = await t.client.callTool({ name: "agent", arguments: { prompt: "x", description: "x" } }, undefined, {
      onprogress: (p) => seen.push(p),
    });
    assert.ok(seen.length >= 2, `got ${seen.length} notifications`);
    assert.match(JSON.stringify(r), /status: completed/);
  } finally {
    await t.close();
  }
});

test("two concurrent send_message calls to one task: one runs, the other is refused", async () => {
  const t = await setup();
  try {
    const first = await t.call("agent", { prompt: "x", description: "x" });
    const id = taskId(first.text)!;
    t.backend.delayMs = 300;
    const [a, b] = await Promise.all([
      t.call("send_message", { task_id: id, message: "one" }),
      t.call("send_message", { task_id: id, message: "two" }),
    ]);
    const results = [a, b];
    assert.equal(results.filter((r) => r.isError && /already running/.test(r.text)).length, 1, JSON.stringify(results));
    assert.equal(results.filter((r) => !r.isError && /status: completed/.test(r.text)).length, 1, JSON.stringify(results));
    assert.equal(t.backend.prompts.length, 2); // the agent call and one message
  } finally {
    await t.close();
  }
});

test("the hard timeout stops a task whose events keep coming faster than the guard tick", async () => {
  const t = await setup({ SUBHARNESS_TIMEOUT: "1", SUBHARNESS_READ_STEPS: "0" });
  try {
    t.backend.stepEveryMs = 100;
    const started = Date.now();
    const r = await t.call("agent", { prompt: "chatty", description: "chatty" });
    assert.ok(Date.now() - started < 2500, `took ${Date.now() - started} ms`);
    assert.match(r.text, /status: stopped/);
    assert.match(r.text, /timeout/);
  } finally {
    await t.close();
  }
});

test("isolated sessions are created with the rule that denies paths outside the worktree", async () => {
  const t = await setup();
  try {
    const git = (...a: string[]) => execFileSync("git", ["-C", t.project, ...a], { stdio: "pipe" });
    git("init", "-q");
    writeFileSync(join(t.project, "a.txt"), "a\n");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
    await t.call("agent", { prompt: "edit", description: "edit", role: "editor", worktree: true, cwd: t.project });
    await t.call("agent", { prompt: "read", description: "read", cwd: t.project });
    assert.deepEqual(t.backend.sessions[0].permissions, sessionRules({ shell: "sandbox", allow: [] }));
    assert.deepEqual(t.backend.sessions[0].permissions?.[0], { action: "*", resource: "*", effect: "deny" });
    assert.ok(t.backend.sessions[0].permissions?.some((r) => r.action === "external_directory" && r.effect === "deny"));
    assert.equal(t.backend.sessions[1].permissions, undefined);
  } finally {
    await t.close();
  }
});

test("send_message resumes a stored editor task in cwd, and refuses any task of another agent type", async () => {
  const stored = (id: string, agent: string, worktree?: object) => ({
    id, description: "tampered", agent, cwd: tmpdir(), mode: "edit", status: "completed", createdAt: Date.now(),
    counters: { steps: 0, edits: 0, compactions: 0, nudges: 0 }, ...(worktree ? { worktree } : {}),
  });
  const t = await setup({}, (stateDir) => {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, "tasks.json"), JSON.stringify({ tasks: [
      stored("ses_cwd", "subharness-editor"),
      stored("ses_build", "build", { path: tmpdir(), branch: "subharness/x" }), // an isolated build task from before v0.1's rule
    ] }));
  });
  try {
    const b = await t.call("send_message", { task_id: "ses_build", message: "go" });
    assert.equal(b.isError, true);
    assert.match(b.text, /no longer runs/);
    assert.equal(t.backend.prompts.length, 0);
    const r = await t.call("send_message", { task_id: "ses_cwd", message: "go" });
    assert.equal(r.isError, false, r.text);
    assert.deepEqual(t.backend.permissionUpdates[0].permissions, sessionRules({ shell: "none", allow: [] }));
  } finally {
    await t.close();
  }
});

test("send_message re-applies the editor session rules of the stored shell mode before the prompt", async () => {
  const wt = mkdtempSync(join(tmpdir(), "subharness-wt-"));
  const stored = (id: string, extra: object) => ({
    id, description: "edit", agent: "subharness-editor", cwd: wt, mode: "edit", status: "completed", createdAt: Date.now(),
    counters: { steps: 0, edits: 0, compactions: 0, nudges: 0 }, worktree: { path: wt, branch: "subharness/x" }, ...extra,
  });
  const t = await setup({}, (stateDir) => {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, "tasks.json"), JSON.stringify({ tasks: [
      stored("ses_shell", { editorShell: true }), // before shell modes: the sandboxed shell
      stored("ses_old", {}), // a record from before the field: no shell
    ] }));
  });
  try {
    for (const [id, shell] of [["ses_shell", "sandbox"], ["ses_old", "none"]] as const) {
      const r = await t.call("send_message", { task_id: id, message: "go on" });
      assert.equal(r.isError, false, r.text);
      const u = t.backend.permissionUpdates.find((x) => x.id === id);
      assert.ok(u, id);
      assert.deepEqual(u.permissions, sessionRules({ shell, allow: [] }));
      assert.ok(u.promptsBefore < t.backend.prompts.length && t.backend.prompts[u.promptsBefore].id === id, "rules before the prompt");
    }
    const saved = JSON.parse(readFileSync(join(t.stateDir, "tasks.json"), "utf8")).tasks.find((x: { id: string }) => x.id === "ses_shell");
    assert.equal(saved.shell, "sandbox");
    assert.equal(saved.editorShell, undefined);
  } finally {
    await t.close();
    rmSync(wt, { recursive: true, force: true });
  }
});

test("isolation is refused for a repo with a tracked symlink leaving the worktree; the worktree is removed", async () => {
  const t = await setup();
  try {
    const git = (...a: string[]) => execFileSync("git", ["-C", t.project, ...a], { stdio: "pipe", encoding: "utf8" });
    git("init", "-q");
    writeFileSync(join(t.project, "a.txt"), "a\n");
    symlinkSync(t.root, join(t.project, "lnk"));
    symlinkSync("a.txt", join(t.project, "ok-link"));
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
    const r = await t.call("agent", { prompt: "edit", description: "edit", role: "editor", worktree: true, cwd: t.project });
    assert.equal(r.isError, true);
    assert.match(r.text, /symlink/);
    assert.match(r.text, /\blnk\b/);
    assert.doesNotMatch(r.text, /ok-link/);
    assert.equal(t.backend.sessions.length, 0);
    assert.equal(git("branch", "--list", "subharness/*").trim(), "");
    assert.doesNotMatch(git("worktree", "list"), /worktrees/);
    assert.deepEqual(existsSync(join(t.stateDir, "worktrees")) ? readdirSync(join(t.stateDir, "worktrees")) : [], []);
  } finally {
    await t.close();
  }
});

test("a read-only task in a repo tracking symlinks that leave the project runs, with a warning naming up to 5 of them", async () => {
  const t = await setup();
  try {
    const git = (...a: string[]) => execFileSync("git", ["-C", t.project, ...a], { stdio: "pipe", encoding: "utf8" });
    git("init", "-q");
    writeFileSync(join(t.project, "a.txt"), "a\n");
    symlinkSync("a.txt", join(t.project, "ok-link"));
    const clean = await t.call("agent", { prompt: "read", description: "read", cwd: t.project });
    assert.doesNotMatch(clean.text, /Warning/); // untracked symlinks are not checked; no tracked ones yet
    for (let i = 1; i <= 7; i++) symlinkSync(t.root, join(t.project, `out${i}`));
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
    const r = await t.call("agent", { prompt: "read", description: "read", cwd: t.project });
    assert.equal(r.isError, false, r.text);
    assert.match(r.text, /status: completed/);
    const warning = r.text.split("\n").find((l) => l.startsWith("Warning:"));
    assert.ok(warning, r.text);
    assert.match(warning, /symlink/);
    assert.match(warning, /out1, out2, out3, out4, out5 and 2 more/);
    assert.doesNotMatch(warning, /ok-link/);
  } finally {
    await t.close();
  }
});

test("an edit task whose worktree .git was changed is failed and the file restored", async () => {
  const t = await setup();
  try {
    const git = (...a: string[]) => execFileSync("git", ["-C", t.project, ...a], { stdio: "pipe" });
    git("init", "-q");
    writeFileSync(join(t.project, "a.txt"), "a\n");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
    t.backend.delayMs = 100;
    const orig = t.backend.prompt.bind(t.backend);
    t.backend.prompt = async (id, o) => { // the "subagent" replaces .git during its turn
      await orig(id, o);
      const cwd = t.backend.sessions.find((s) => s.id === id)!.cwd;
      writeFileSync(join(cwd, ".git"), "gitdir: evil\n");
    };
    const r = await t.call("agent", { prompt: "edit", description: "edit", role: "editor", worktree: true, cwd: t.project });
    assert.match(r.text, /status: failed/);
    assert.match(r.text, /worktree \.git was modified by the subagent; restored/);
    const wt = t.backend.sessions[0].cwd;
    assert.match(readFileSync(join(wt, ".git"), "utf8"), /^gitdir: .*worktrees/);
  } finally {
    await t.close();
  }
});

// --- worktree and shell parameters ---

function gitInit(dir: string) {
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { stdio: "pipe", encoding: "utf8" });
  git("init", "-q");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
  return git;
}
const EDIT = { prompt: "edit", description: "edit", subagent_type: "subharness-editor" };
const storedTasks = () => (t: { stateDir: string }) => JSON.parse(readFileSync(join(t.stateDir, "tasks.json"), "utf8")).tasks;

test("editor needs worktree: the error names true and false", async () => {
  const t = await setup();
  try {
    const r = await t.call("agent", { ...EDIT, cwd: t.project });
    assert.equal(r.isError, true);
    assert.match(r.text, /worktree: true/);
    assert.match(r.text, /worktree: false/);
    assert.equal(t.backend.sessions.length, 0);
  } finally {
    await t.close();
  }
});

test("reader ignores worktree and shell", async () => {
  const t = await setup();
  try {
    gitInit(t.project);
    const r = await t.call("agent", { prompt: "r", description: "r", subagent_type: "subharness-reader", worktree: true, shell: "unsandboxed", cwd: t.project });
    assert.equal(r.isError, false, r.text);
    assert.equal(t.backend.sessions[0].cwd, t.project);
    assert.equal(t.backend.sessions[0].permissions, undefined);
    assert.equal(t.backend.prompts[0].agent, "subharness-reader");
  } finally {
    await t.close();
  }
});

test("editor in cwd: no worktree, session in cwd, session rules applied", async () => {
  const t = await setup();
  try {
    const git = gitInit(t.project);
    const r = await t.call("agent", { ...EDIT, worktree: false, cwd: t.project });
    assert.equal(r.isError, false, r.text);
    assert.equal(t.backend.sessions[0].cwd, t.project);
    assert.deepEqual(t.backend.sessions[0].permissions, sessionRules({ shell: "sandbox", allow: [] }));
    assert.doesNotMatch(git("worktree", "list"), /\.subharness/);
    const rec = storedTasks()(t)[0];
    assert.equal(rec.mode, "edit");
    assert.equal(rec.worktree, undefined);
  } finally {
    await t.close();
  }
});

test("editor in cwd: a non-git folder is allowed", async () => {
  const t = await setup();
  try {
    const r = await t.call("agent", { ...EDIT, worktree: false, cwd: t.project });
    assert.equal(r.isError, false, r.text);
    assert.equal(t.backend.sessions[0].cwd, t.project);
  } finally {
    await t.close();
  }
});

test("editor in cwd: a broad directory is refused", async () => {
  const t = await setup();
  try {
    const r = await t.call("agent", { ...EDIT, worktree: false, cwd: "/" });
    assert.equal(r.isError, true);
    assert.equal(t.backend.sessions.length, 0);
  } finally {
    await t.close();
  }
});

test("editor in cwd: tracked symlinks leading outside are refused", async () => {
  const t = await setup();
  try {
    symlinkSync(t.root, join(t.project, "lnk"));
    gitInit(t.project);
    const r = await t.call("agent", { ...EDIT, worktree: false, cwd: t.project });
    assert.equal(r.isError, true);
    assert.match(r.text, /symlink/);
    assert.match(r.text, /\blnk\b/);
    assert.equal(t.backend.sessions.length, 0);
  } finally {
    await t.close();
  }
});

test("default shell on the private server is sandbox", async () => {
  const t = await setup();
  try {
    gitInit(t.project);
    const r = await t.call("agent", { ...EDIT, worktree: true, cwd: t.project });
    assert.equal(r.isError, false, r.text);
    assert.deepEqual(t.backend.sessions[0].permissions, sessionRules({ shell: "sandbox", allow: [] }));
    assert.equal(storedTasks()(t)[0].shell, "sandbox");
    assert.doesNotMatch(r.text, /without OS sandboxing/);
  } finally {
    await t.close();
  }
});

test("sandbox plugin that failed to load: the agent result carries the unconfined warning", async () => {
  for (const shell of ["sandbox", "allowlist"] as const) {
    const t = await setup({ SUBHARNESS_SHELL_MODES: "none,sandbox,allowlist", SUBHARNESS_SHELL_ALLOW: "git *" });
    try {
      t.backend.pluginLoad = { state: "failed", why: "opencode could not load the opencode-sandbox plugin (Plugin failed to load)" };
      const r = await t.call("agent", { ...EDIT, worktree: false, shell, cwd: t.project });
      assert.equal(r.isError, false, r.text);
      assert.match(r.text, /Warning: the shell runs without OS sandboxing: opencode could not load the opencode-sandbox plugin/);
      assert.equal(r.text.split("\n").filter((l) => /without OS sandboxing/.test(l)).length, 1);
    } finally {
      await t.close();
    }
  }
});

test("sandbox plugin pending or loaded: no warning; shell none: no check", async () => {
  const t = await setup();
  try {
    for (const p of [{ state: "pending" }, { state: "loaded" }] as const) {
      t.backend.pluginLoad = p;
      const r = await t.call("agent", { ...EDIT, worktree: false, cwd: t.project });
      assert.doesNotMatch(r.text, /without OS sandboxing/);
    }
    t.backend.pluginLoad = { state: "failed", why: "x" };
    const none = await t.call("agent", { ...EDIT, worktree: false, shell: "none", cwd: t.project });
    assert.doesNotMatch(none.text, /without OS sandboxing/);
  } finally {
    await t.close();
  }
});

test("default shell on a shared server is none, with a note saying why", async () => {
  const t = await setup({ SUBHARNESS_SERVER: "shared" });
  try {
    gitInit(t.project);
    const r = await t.call("agent", { ...EDIT, worktree: true, cwd: t.project });
    assert.equal(r.isError, false, r.text);
    assert.deepEqual(t.backend.sessions[0].permissions, sessionRules({ shell: "none", allow: [] }));
    assert.match(r.text, /not subharness's own/);
    assert.equal(r.text.split("\n").filter((l) => /not subharness's own/.test(l)).length, 1);
  } finally {
    await t.close();
  }
});

test("shell: sandbox on a shared server is refused", async () => {
  const t = await setup({ SUBHARNESS_SERVER: "shared" });
  try {
    const r = await t.call("agent", { ...EDIT, worktree: false, shell: "sandbox", cwd: t.project });
    assert.equal(r.isError, true);
    assert.match(r.text, /not subharness's own/);
    assert.match(r.text, /as (you )?configured/);
    assert.equal(t.backend.sessions.length, 0);
  } finally {
    await t.close();
  }
});

test("shell: unsandboxed on the private server is refused", async () => {
  const t = await setup({ SUBHARNESS_SHELL_MODES: "none,sandbox,allowlist,unsandboxed" });
  try {
    const r = await t.call("agent", { ...EDIT, worktree: false, shell: "unsandboxed", cwd: t.project });
    assert.equal(r.isError, true);
    assert.match(r.text, /always sandboxed/);
    assert.equal(t.backend.sessions.length, 0);
  } finally {
    await t.close();
  }
});

test("a shell mode outside SUBHARNESS_SHELL_MODES is refused", async () => {
  const t = await setup({ SUBHARNESS_SERVER: "shared" });
  try {
    const r = await t.call("agent", { ...EDIT, worktree: false, shell: "unsandboxed", cwd: t.project });
    assert.equal(r.isError, true);
    assert.match(r.text, /SUBHARNESS_SHELL_MODES/);
    assert.match(r.text, /none, sandbox, allowlist/);
  } finally {
    await t.close();
  }
});

test("shell: allowlist with an empty SUBHARNESS_SHELL_ALLOW is refused", async () => {
  const t = await setup();
  try {
    const r = await t.call("agent", { ...EDIT, worktree: false, shell: "allowlist", cwd: t.project });
    assert.equal(r.isError, true);
    assert.match(r.text, /SUBHARNESS_SHELL_ALLOW/);
  } finally {
    await t.close();
  }
});

test("the record stores the shell mode", async () => {
  const t = await setup({ SUBHARNESS_SHELL_ALLOW: "npm test" });
  try {
    const r = await t.call("agent", { ...EDIT, worktree: false, shell: "allowlist", cwd: t.project });
    assert.equal(r.isError, false, r.text);
    assert.equal(storedTasks()(t)[0].shell, "allowlist");
    assert.deepEqual(t.backend.sessions[0].permissions, sessionRules({ shell: "allowlist", allow: ["npm test"] }));
  } finally {
    await t.close();
  }
});

test("resume re-checks the stored shell mode against SUBHARNESS_SHELL_MODES and re-applies its rules", async () => {
  const wt = mkdtempSync(join(tmpdir(), "subharness-wt-"));
  const stored = (id: string, extra: object) => ({
    id, description: "edit", agent: "subharness-editor", cwd: wt, mode: "edit", status: "completed", createdAt: Date.now(),
    counters: { steps: 0, edits: 0, compactions: 0, nudges: 0 }, ...extra,
  });
  const t = await setup({ SUBHARNESS_SHELL_MODES: "none" }, (stateDir) => {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, "tasks.json"), JSON.stringify({ tasks: [
      stored("ses_sb", { shell: "sandbox" }),
      stored("ses_old", { editorShell: true, worktree: { path: wt, branch: "subharness/x" } }), // maps to sandbox
      stored("ses_none", { shell: "none" }),
    ] }));
  });
  try {
    for (const id of ["ses_sb", "ses_old"]) {
      const r = await t.call("send_message", { task_id: id, message: "go" });
      assert.equal(r.isError, true, id);
      assert.match(r.text, /SUBHARNESS_SHELL_MODES/);
    }
    const ok = await t.call("send_message", { task_id: "ses_none", message: "go" });
    assert.equal(ok.isError, false, ok.text);
    assert.deepEqual(t.backend.permissionUpdates.map((u) => u.id), ["ses_none"]);
    assert.deepEqual(t.backend.permissionUpdates[0].permissions, sessionRules({ shell: "none", allow: [] }));
  } finally {
    await t.close();
    rmSync(wt, { recursive: true, force: true });
  }
});

function fakeSandbox(t: { backend: FakeBackend }) {
  const log: { op: "add" | "remove"; paths: string[]; sessions: number }[] = [];
  const set = new Set<string>();
  t.backend.sandbox = {
    async add(paths: string[]) { await sleep(5); paths.forEach((p) => set.add(p)); log.push({ op: "add", paths, sessions: t.backend.sessions.length }); },
    async remove(paths: string[]) { paths.forEach((p) => set.delete(p)); log.push({ op: "remove", paths, sessions: t.backend.sessions.length }); },
  };
  return { log, set };
}

test("a worktree's git paths are added to the sandbox before its session; removal drops them", async () => {
  const t = await setup();
  try {
    gitInit(t.project);
    const sb = fakeSandbox(t);
    const ok = await t.call("agent", { ...EDIT, worktree: true, cwd: t.project });
    assert.equal(ok.isError, false, ok.text);
    assert.equal(sb.log[0].op, "add");
    assert.equal(sb.log[0].sessions, 0);
    const common = realpathSync(join(t.project, ".git"));
    assert.ok(sb.log[0].paths.includes(join(common, "objects")));
    assert.ok(sb.log[0].paths.some((p) => p.startsWith(join(common, "worktrees") + "/")));
    t.backend.createError = new Error("session refused");
    const bad = await t.call("agent", { ...EDIT, worktree: true, cwd: t.project });
    assert.equal(bad.isError, true);
    const last = sb.log[sb.log.length - 1];
    assert.equal(last.op, "remove");
    assert.deepEqual(last.paths, sb.log[sb.log.length - 2].paths);
  } finally {
    await t.close();
  }
});

test("concurrent worktree starts: both worktrees' paths are listed, each before its session", async () => {
  const t = await setup();
  try {
    gitInit(t.project);
    const sb = fakeSandbox(t);
    const [a, b] = await Promise.all([
      t.call("agent", { ...EDIT, worktree: true, cwd: t.project, run_in_background: true }),
      t.call("agent", { ...EDIT, worktree: true, cwd: t.project, run_in_background: true }),
    ]);
    assert.equal(a.isError, false, a.text);
    assert.equal(b.isError, false, b.text);
    const adds = sb.log.filter((x) => x.op === "add");
    assert.equal(adds.length, 2);
    const wtDirs = adds.map((x) => x.paths[0]);
    assert.notEqual(wtDirs[0], wtDirs[1]);
    for (const d of wtDirs) assert.ok(sb.set.has(d), d);
    for (const s of t.backend.sessions) {
      const name = s.cwd.split("/").pop()!;
      const add = adds.find((x) => x.paths[0].endsWith("/" + name));
      assert.ok(add, s.cwd);
      assert.ok(add.sessions < t.backend.sessions.indexOf(s) + 1, "paths added before the session");
    }
  } finally {
    await t.close();
  }
});

test("resuming a worktree task re-adds its sandbox paths", async () => {
  const t = await setup();
  try {
    gitInit(t.project);
    const sb = fakeSandbox(t);
    const r = await t.call("agent", { ...EDIT, worktree: true, cwd: t.project });
    const id = taskId(r.text)!;
    const first = sb.log[0].paths;
    sb.set.clear();
    const m = await t.call("send_message", { task_id: id, message: "more" });
    assert.equal(m.isError, false, m.text);
    assert.deepEqual(sb.log[sb.log.length - 1], { op: "add", paths: first, sessions: 1 });
  } finally {
    await t.close();
  }
});

test("an unavailable sandbox adds exactly one line to a sandbox-mode result", async () => {
  const t = await setup({}, undefined, undefined, undefined, () => ({ state: "unavailable", why: "bwrap (bubblewrap) was not found on PATH" }));
  try {
    const r = await t.call("agent", { ...EDIT, worktree: false, cwd: t.project });
    assert.equal(r.isError, false, r.text);
    const lines = r.text.split("\n").filter((l) => /without OS sandboxing/.test(l));
    assert.equal(lines.length, 1, r.text);
    assert.match(lines[0], /bwrap/);
    const n = await t.call("agent", { ...EDIT, worktree: false, shell: "none", cwd: t.project });
    assert.doesNotMatch(n.text, /without OS sandboxing/);
  } finally {
    await t.close();
  }
});

test("resuming an editor in cwd repeats the outward-symlink refusal", async () => {
  const t = await setup();
  try {
    const git = gitInit(t.project);
    const r = await t.call("agent", { ...EDIT, worktree: false, cwd: t.project });
    assert.equal(r.isError, false, r.text);
    const id = taskId(r.text)!;
    symlinkSync(t.root, join(t.project, "lnk"));
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "link");
    const m = await t.call("send_message", { task_id: id, message: "more" });
    assert.equal(m.isError, true);
    assert.match(m.text, /symlink.*\blnk\b/s);
    assert.equal(t.backend.prompts.length, 1);
  } finally {
    await t.close();
  }
});
