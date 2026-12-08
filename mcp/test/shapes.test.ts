import { test } from "node:test";
import assert from "node:assert/strict";
import { isSubharnessWorktreePath } from "../src/worktree.ts";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { loadConfig } from "../src/config.ts";
import { Limiter } from "../src/limiter.ts";
import { TaskRegistry } from "../src/registry.ts";
import { SHAPES } from "../src/shapes/index.ts";
import type { ShapeId } from "../src/shapes/index.ts";
import { registerTools } from "../src/tools.ts";
import { mapAgentType } from "../src/shapes/common.ts";
import { BackendUnavailable } from "../src/opencode.ts";
import { FakeBackend } from "./fake-backend.ts";

async function listShape(shape: ShapeId) {
  const root = mkdtempSync(join(tmpdir(), "subharness-shapes-"));
  const cfg = loadConfig({ SUBHARNESS_STATE_DIR: join(root, "state") });
  const server = new McpServer({ name: "subharness", version: "0.0.0" }, { capabilities: { tools: {} } });
  registerTools(server, {
    cfg, backend: new FakeBackend(), registry: TaskRegistry.load(join(root, "tasks.json")),
    limiter: new Limiter(1), processCwd: root,
  }, shape);
  const client = new Client({ name: "test", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    return (await client.listTools()).tools;
  } finally {
    await client.close();
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
}

test("every shape lists short names, opencode in each description and small schemas", async () => {
  for (const shape of Object.values(SHAPES)) {
    const tools = await listShape(shape.id);
    assert.ok(tools.length > 0, shape.id);
    for (const t of tools) {
      // Grok's native get_command_or_subagent_output is 30 characters; the shape mirrors it exactly.
      assert.match(t.name, shape.id === "grok" ? /^[A-Za-z0-9_-]{1,30}$/ : /^[A-Za-z0-9_-]{1,29}$/, `${shape.id}: ${t.name}`);
      assert.match(t.description ?? "", /opencode/, `${shape.id}: ${t.name}`);
      assert.ok(JSON.stringify(t.inputSchema).length < 5000, `${shape.id}: ${t.name} schema too large`);
    }
  }
});

test("the generic shape lists today's six tools and config", async () => {
  const tools = await listShape("generic");
  assert.deepEqual(tools.map((t) => t.name), ["agent", "send_message", "wait", "stop", "list", "models", "config"]);
});

async function callShape(shape: ShapeId, name: string, args: Record<string, unknown>, env: Record<string, string> = {}, delayMs = 0, gitProject = false) {
  const root = mkdtempSync(join(tmpdir(), "subharness-shapes-"));
  const project = join(root, "project");
  mkdirSync(project);
  if (gitProject) {
    const git = (...a: string[]) => execFileSync("git", ["-C", project, ...a], { stdio: "pipe" });
    git("init", "-q");
    writeFileSync(join(project, "a.txt"), "a\n");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
  }
  const stateDir = join(root, "state");
  const cfg = loadConfig({ SUBHARNESS_STATE_DIR: stateDir, ...env });
  const backend = new FakeBackend();
  backend.delayMs = delayMs;
  const server = new McpServer({ name: "subharness", version: "0.0.0" }, { capabilities: { tools: {} } });
  registerTools(server, {
    cfg, backend, registry: TaskRegistry.load(join(root, "tasks.json")), limiter: new Limiter(1), processCwd: project,
    sandboxStatus: () => ({ state: "active" }), // host-independent: CI runners may lack socat or a working bwrap
  }, shape);
  const client = new Client({ name: "test", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    const r = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    const list = (await client.callTool({ name: "list", arguments: {} })) as { content: { text: string }[] };
    return { text: r.content.map((c) => c.text).join("\n"), isError: r.isError === true, backend, stateDir, project, listText: list.content.map((c) => c.text).join("\n") };
  } finally {
    await client.close();
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
}

test("mapAgentType maps reader-like names, the editor and passes unknown names through", () => {
  for (const n of [undefined, "explore", "subagent_explore", "research", "codebase_investigator", "generalist", "general-purpose", "subagent_general", "subharness-reader"]) {
    assert.deepEqual(mapAgentType(n, false), { subagent_type: "subharness-reader" }, String(n));
    assert.deepEqual(mapAgentType(n, true), { subagent_type: "subharness-editor", worktree: true }, String(n));
    if (n === undefined) assert.deepEqual(mapAgentType(n, false, true), { subagent_type: "subharness-editor", worktree: true });
    else assert.throws(() => mapAgentType(n, false, true), /worktree: true is not valid for the read-only agent type.*subharness-editor/, String(n));
    assert.deepEqual(mapAgentType(n, true, true), { subagent_type: "subharness-editor", worktree: true }, `${n} isolation worktree still lifts`);
    assert.deepEqual(mapAgentType(n, false, false), { subagent_type: "subharness-reader" }, `${n} bare worktree false stays a reader`);
  }
  assert.deepEqual(mapAgentType("subharness-editor", false), { subagent_type: "subharness-editor", worktree: true });
  assert.deepEqual(mapAgentType("subharness-editor", false, false), { subagent_type: "subharness-editor", worktree: false });
  assert.throws(() => mapAgentType("subharness-editor", true, false), /disagree/);
  assert.deepEqual(mapAgentType("browser_agent", false), { subagent_type: "browser_agent" });
});

test("gemini and cline list their spawn tool and the four companions", async () => {
  assert.deepEqual((await listShape("gemini")).map((t) => t.name), ["invoke_agent", "wait", "stop", "list", "models", "config"]);
  assert.deepEqual((await listShape("cline")).map((t) => t.name), ["spawn_agent", "wait", "stop", "list", "models", "config"]);
});

test("gemini invoke_agent runs the reader and words the result", async () => {
  const r = await callShape("gemini", "invoke_agent", { agent_name: "codebase_investigator", prompt: "look around the code base now please" });
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /^Subagent 'codebase_investigator' finished\.\nTermination Reason: completed\nResult:\n/);
  assert.match(r.text, /the report/);
  assert.equal(r.backend.prompts[0].agent, "subharness-reader");
});

test("gemini invoke_agent refuses an unknown agent with today's wording", async () => {
  const r = await callShape("gemini", "invoke_agent", { agent_name: "browser_agent", prompt: "x" });
  assert.equal(r.isError, true);
  assert.match(r.text, /subagent_type "browser_agent" is not available/);
});

test("gemini and cline results name wait and a task id when moved to the background", async () => {
  const env = { SUBHARNESS_FOREGROUND_SECONDS: "1" };
  for (const [shape, tool, args] of [
    ["gemini", "invoke_agent", { agent_name: "generalist", prompt: "slow task" }],
    ["cline", "spawn_agent", { systemPrompt: "You are slow.", task: "slow task" }],
  ] as const) {
    const r = await callShape(shape, tool, args, env, 2500);
    assert.match(r.text, /call wait with this task_id/, shape);
    assert.match(r.text, /task_id: [A-Za-z0-9_-]+/, shape);
  }
});

test("cline spawn_agent joins systemPrompt and task", async () => {
  const r = await callShape("cline", "spawn_agent", { systemPrompt: "You are terse.", task: "Count the files." });
  assert.equal(r.isError, false, r.text);
  assert.equal(r.backend.prompts[0].text, "You are terse.\n\nCount the files.");
  assert.equal(r.backend.prompts[0].agent, "subharness-reader");
});

test("editor paths through the Gemini and Cline shapes run in a worktree", async () => {
  for (const [shape, tool, args] of [
    ["gemini", "invoke_agent", { agent_name: "generalist", prompt: "edit it", isolation: "worktree" }],
    ["gemini", "invoke_agent", { agent_name: "subharness-editor", prompt: "edit it", isolation: "worktree" }],
    ["cline", "spawn_agent", { systemPrompt: "You edit.", task: "edit it", isolation: "worktree" }],
  ] as const) {
    const r = await callShape(shape, tool, args, {}, 0, true);
    assert.equal(r.isError, false, `${shape}: ${r.text}`);
    assert.equal(r.backend.prompts[0].agent, "subharness-editor", shape);
    const wt = r.backend.sessions[0].cwd;
    assert.ok(isSubharnessWorktreePath(wt), `${shape}: ${wt}`);
    assert.notEqual(wt, r.project, shape);
  }
});

test("gemini's description is the first five words of the prompt", async () => {
  const r = await callShape("gemini", "invoke_agent", { agent_name: "generalist", prompt: "  one two three four five six seven " });
  assert.match(r.listText, /one two three four five(?! six)/);
  assert.doesNotMatch(r.listText, /six/);
});

async function codexSession(env: Record<string, string> = {}, seed?: (stateDir: string) => void, gitProject = false, shape: ShapeId = "codex") {
  const root = mkdtempSync(join(tmpdir(), "subharness-codex-"));
  const project = join(root, "project");
  mkdirSync(project);
  if (gitProject) {
    const git = (...a: string[]) => execFileSync("git", ["-C", project, ...a], { stdio: "pipe" });
    git("init", "-q");
    writeFileSync(join(project, "a.txt"), "a\n");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
  }
  const stateDir = join(root, "state");
  seed?.(stateDir);
  const cfg = loadConfig({ SUBHARNESS_STATE_DIR: stateDir, ...env });
  const backend = new FakeBackend();
  const server = new McpServer({ name: "subharness", version: "0.0.0" }, { capabilities: { tools: {} } });
  registerTools(server, {
    cfg, backend, registry: TaskRegistry.load(join(stateDir, "tasks.json")), limiter: new Limiter(1), processCwd: project,
    sandboxStatus: () => ({ state: "active" }), // host-independent: CI runners may lack socat or a working bwrap
  }, shape);
  const client = new Client({ name: "test", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return {
    backend, stateDir, project,
    async call(name: string, args: Record<string, unknown> = {}) {
      const r = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
      return { text: r.content.map((c) => c.text).join("\n"), isError: r.isError === true };
    },
    async close() {
      await client.close();
      await server.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("codex lists its five tools and models", async () => {
  assert.deepEqual((await listShape("codex")).map((t) => t.name), ["spawn_agent", "send_input", "wait_agent", "close_agent", "list_agents", "models", "config"]);
});

test("codex spawn_agent returns JSON with the task id and runs in the background", async () => {
  const t = await codexSession();
  try {
    const r = await t.call("spawn_agent", { message: "one two three four five six seven" });
    assert.equal(r.isError, false, r.text);
    const j = JSON.parse(r.text);
    assert.equal(j.nickname, "one two three four five");
    const l = await t.call("list_agents");
    assert.ok(l.text.includes(j.agent_id), l.text);
    assert.equal(t.backend.prompts[0].agent, "subharness-reader");
  } finally {
    await t.close();
  }
});

test("codex wait_agent reports each status, timed_out while one still runs, then the report", async () => {
  const t = await codexSession();
  try {
    const a = JSON.parse((await t.call("spawn_agent", { message: "fast task" })).text).agent_id;
    await t.call("wait_agent", { targets: [a], timeout_ms: 5000 });
    t.backend.stepEveryMs = 20; // the next task never finishes on its own
    const b = JSON.parse((await t.call("spawn_agent", { message: "endless task" })).text).agent_id;
    const r = await t.call("wait_agent", { targets: [a, b], timeout_ms: 300 });
    assert.equal(r.isError, false, r.text);
    const first = r.text.split("\n")[0];
    assert.deepEqual(JSON.parse(first), { status: { [a]: "completed", [b]: "running" }, timed_out: true });
    assert.match(r.text, /the report/);
    const done = await t.call("wait_agent", { targets: [a], timeout_ms: 300 });
    assert.deepEqual(JSON.parse(done.text.split("\n")[0]), { status: { [a]: "completed" }, timed_out: false });
    const c = await t.call("close_agent", { target: b });
    assert.equal(c.isError, false, c.text);
    assert.match(c.text, /status: stopped/);
  } finally {
    await t.close();
  }
});

test("codex send_input and close_agent keep today's ownership errors for another window's task", async () => {
  const t = await codexSession({}, (stateDir) => {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, "tasks.json"), JSON.stringify({ tasks: [{
      id: "ses_other", description: "elsewhere", agent: "subharness-reader", cwd: tmpdir(), mode: "read", status: "running",
      createdAt: Date.now() - 1000, counters: { steps: 1, edits: 0, compactions: 0, nudges: 0 }, owner: process.ppid, updatedAt: Date.now() - 1000,
    }] }));
  });
  try {
    const s = await t.call("send_input", { target: "ses_other", message: "carry on" });
    assert.equal(s.isError, true, s.text);
    assert.match(s.text, /another Claude Code window/);
    const c = await t.call("close_agent", { target: "ses_other" });
    assert.equal(c.isError, true, c.text);
    assert.match(c.text, /another Claude Code window/);
    assert.equal(t.backend.prompts.length, 0);
  } finally {
    await t.close();
  }
});

test("codex send_input resumes a finished task in the background", async () => {
  const t = await codexSession();
  try {
    const a = JSON.parse((await t.call("spawn_agent", { message: "first task" })).text).agent_id;
    await t.call("wait_agent", { targets: [a], timeout_ms: 5000 });
    const s = await t.call("send_input", { target: a, message: "and more" });
    assert.equal(s.isError, false, s.text);
    assert.deepEqual(JSON.parse(s.text), { agent_id: a });
    assert.equal(t.backend.prompts.at(-1)!.text, "and more");
  } finally {
    await t.close();
  }
});

test("codex spawn_agent with isolation worktree runs the editor in a worktree", async () => {
  const t = await codexSession({}, undefined, true);
  try {
    const r = await t.call("spawn_agent", { message: "edit it", agent_type: "explore", isolation: "worktree" });
    assert.equal(r.isError, false, r.text);
    const id = JSON.parse(r.text).agent_id;
    await t.call("wait_agent", { targets: [id], timeout_ms: 5000 });
    assert.equal(t.backend.prompts[0].agent, "subharness-editor");
    const wt = t.backend.sessions[0].cwd;
    assert.ok(isSubharnessWorktreePath(wt), wt);
    assert.notEqual(wt, t.project);
  } finally {
    await t.close();
  }
});

test("codex wait_agent keeps the adoption and interruption notes", async () => {
  const dead = execFileSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"]).toString();
  const t = await codexSession({}, (stateDir) => {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, "tasks.json"), JSON.stringify({ tasks: [{
      id: "ses_orphan", description: "orphaned", agent: "subharness-reader", cwd: tmpdir(), mode: "read", status: "running",
      createdAt: Date.now() - 1000, counters: { steps: 1, edits: 0, compactions: 0, nudges: 0 }, owner: Number(dead), updatedAt: Date.now() - 1000,
    }] }));
  });
  try {
    t.backend.sessions.push({ id: "ses_old1", cwd: t.project, title: "old read" });
    const o = await t.call("wait_agent", { targets: ["ses_orphan"], timeout_ms: 1000 });
    assert.equal(o.isError, false, o.text);
    assert.match(o.text, /marked interrupted/);
    assert.match(o.text, /send_input resumes it/);
    assert.doesNotMatch(o.text, /send_message/);
    const a = await t.call("wait_agent", { targets: ["ses_old1"], timeout_ms: 1000 });
    assert.equal(a.isError, false, a.text);
    assert.match(a.text, /run state is unknown/);
  } finally {
    await t.close();
  }
});

const copilotSession = (env: Record<string, string> = {}, seed?: (stateDir: string) => void, gitProject = false) =>
  codexSession(env, seed, gitProject, "copilot");

test("copilot lists task, read_agent, write_agent, list_agents, stop_agent and models", async () => {
  assert.deepEqual((await listShape("copilot")).map((t) => t.name), ["task", "read_agent", "write_agent", "list_agents", "stop_agent", "models", "config"]);
});

test("copilot task in the background returns the agent_id at once; read_agent wait false shows running", async () => {
  const t = await copilotSession();
  try {
    t.backend.stepEveryMs = 20; // never finishes on its own
    const r = await t.call("task", { description: "slow", prompt: "endless task", mode: "background" });
    assert.equal(r.isError, false, r.text);
    const id = /agent_id=([A-Za-z0-9_-]+)/.exec(r.text)![1];
    const started = Date.now();
    const s = await t.call("read_agent", { agent_id: id, wait: false });
    assert.ok(Date.now() - started < 1000);
    assert.equal(s.isError, false, s.text);
    assert.match(s.text, /status: running/);
    await t.call("stop_agent", { agent_id: id });
  } finally {
    await t.close();
  }
});

test("copilot task in sync mode runs the reader and returns the report", async () => {
  const t = await copilotSession();
  try {
    const r = await t.call("task", { description: "look", prompt: "look around", agent_type: "explore" });
    assert.equal(r.isError, false, r.text);
    assert.match(r.text, /the report/);
    assert.match(r.text, /agent_id: /);
    assert.equal(t.backend.prompts[0].agent, "subharness-reader");
  } finally {
    await t.close();
  }
});

test("copilot task refuses rubber-duck", async () => {
  const t = await copilotSession();
  try {
    const r = await t.call("task", { description: "x", prompt: "x", agent_type: "rubber-duck" });
    assert.equal(r.isError, true, r.text);
    assert.match(r.text, /not available/);
    assert.equal(t.backend.prompts.length, 0);
  } finally {
    await t.close();
  }
});

test("copilot list_agents hides finished tasks unless include_completed", async () => {
  const t = await copilotSession();
  try {
    const done = /agent_id: ([A-Za-z0-9_-]+)/.exec((await t.call("task", { description: "a", prompt: "fast task" })).text)![1];
    t.backend.stepEveryMs = 20;
    const live = /agent_id[:=] ?([A-Za-z0-9_-]+)/.exec((await t.call("task", { description: "b", prompt: "endless", mode: "background" })).text)![1];
    const some = await t.call("list_agents");
    assert.ok(some.text.includes(live), some.text);
    assert.ok(!some.text.includes(done), some.text);
    assert.match(some.text, /Agent types:/);
    const all = await t.call("list_agents", { include_completed: true });
    assert.ok(all.text.includes(live) && all.text.includes(done), all.text);
    await t.call("stop_agent", { agent_id: live });
  } finally {
    await t.close();
  }
});

test("copilot write_agent resumes a finished task; read_agent waits for it", async () => {
  const t = await copilotSession();
  try {
    const id = /agent_id: ([A-Za-z0-9_-]+)/.exec((await t.call("task", { description: "a", prompt: "first" })).text)![1];
    const w = await t.call("write_agent", { agent_id: id, message: "and more" });
    assert.equal(w.isError, false, w.text);
    assert.equal(t.backend.prompts.at(-1)!.text, "and more");
    const r = await t.call("read_agent", { agent_id: id, wait: true, timeout: 5 });
    assert.equal(r.isError, false, r.text);
    assert.match(r.text, /status: completed/);
  } finally {
    await t.close();
  }
});

test("copilot write_agent and stop_agent keep the ownership errors for another window's task", async () => {
  const t = await copilotSession({}, (stateDir) => {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, "tasks.json"), JSON.stringify({ tasks: [{
      id: "ses_other", description: "elsewhere", agent: "subharness-reader", cwd: tmpdir(), mode: "read", status: "running",
      createdAt: Date.now() - 1000, counters: { steps: 1, edits: 0, compactions: 0, nudges: 0 }, owner: process.ppid, updatedAt: Date.now() - 1000,
    }] }));
  });
  try {
    const w = await t.call("write_agent", { agent_id: "ses_other", message: "carry on" });
    assert.equal(w.isError, true, w.text);
    assert.match(w.text, /another Claude Code window/);
    const s = await t.call("stop_agent", { agent_id: "ses_other" });
    assert.equal(s.isError, true, s.text);
  } finally {
    await t.close();
  }
});

test("copilot read_agent prints the interruption note naming write_agent", async () => {
  const dead = execFileSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"]).toString();
  const t = await copilotSession({}, (stateDir) => {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, "tasks.json"), JSON.stringify({ tasks: [{
      id: "ses_orphan", description: "orphaned", agent: "subharness-reader", cwd: tmpdir(), mode: "read", status: "running",
      createdAt: Date.now() - 1000, counters: { steps: 1, edits: 0, compactions: 0, nudges: 0 }, owner: Number(dead), updatedAt: Date.now() - 1000,
    }] }));
  });
  try {
    const o = await t.call("read_agent", { agent_id: "ses_orphan", wait: true, timeout: 1 });
    assert.equal(o.isError, false, o.text);
    assert.match(o.text, /marked interrupted/);
    assert.match(o.text, /write_agent resumes it/);
    assert.doesNotMatch(o.text, /send_message|follow-up message resumes/);
  } finally {
    await t.close();
  }
});

test("copilot task with isolation worktree runs the editor in a worktree", async () => {
  const t = await copilotSession({}, undefined, true);
  try {
    const r = await t.call("task", { description: "edit", prompt: "edit it", agent_type: "explore", isolation: "worktree" });
    assert.equal(r.isError, false, r.text);
    assert.equal(t.backend.prompts[0].agent, "subharness-editor");
    const wt = t.backend.sessions[0].cwd;
    assert.ok(isSubharnessWorktreePath(wt), wt);
    assert.notEqual(wt, t.project);
  } finally {
    await t.close();
  }
});

test("copilot list_agents uses agent_id labels and ignores status text inside a description", async () => {
  const t = await copilotSession();
  try {
    await t.call("task", { description: "x | status: running | y", prompt: "fast task" });
    t.backend.stepEveryMs = 20;
    const live = /agent_id[:=] ?([A-Za-z0-9_-]+)/.exec((await t.call("task", { description: "b", prompt: "endless", mode: "background" })).text)![1];
    const some = await t.call("list_agents");
    assert.match(some.text, /agent_id: /);
    assert.doesNotMatch(some.text, /task_id/);
    assert.ok(some.text.includes(live));
    assert.ok(!some.text.includes("x | status: running | y"), some.text);
    const all = await t.call("list_agents", { include_completed: true });
    assert.ok(all.text.includes("x | status: running | y"), all.text);
    const s = await t.call("stop_agent", { agent_id: live });
    assert.match(s.text, /agent_id: /);
    assert.doesNotMatch(s.text, /task_id/);
    const none = await t.call("list_agents");
    assert.match(none.text, /No active agents\./);
    assert.doesNotMatch(none.text, /task_id/);
  } finally {
    await t.close();
  }
});

test("copilot sync task outliving the foreground limit names read_agent without isError", async () => {
  const t = await copilotSession({ SUBHARNESS_FOREGROUND_SECONDS: "1" });
  try {
    t.backend.delayMs = 2500;
    const r = await t.call("task", { description: "slow", prompt: "slow task" });
    assert.equal(r.isError, false, r.text);
    assert.match(r.text, /call read_agent with this agent_id/);
  } finally {
    await t.close();
  }
});

test("copilot stop_agent labels the real status line, not one quoted in the result", async () => {
  const quoted = "task_id: ses_q | status: completed | steps 1, edits 0, compactions 0, nudges 0";
  const t = await copilotSession({}, (stateDir) => {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, "tasks.json"), JSON.stringify({ tasks: [{
      id: "ses_q", description: "quoting", agent: "subharness-reader", cwd: tmpdir(), mode: "read", status: "completed", result: quoted,
      createdAt: Date.now() - 1000, finishedAt: Date.now() - 500, counters: { steps: 1, edits: 0, compactions: 0, nudges: 0 }, owner: process.ppid, updatedAt: Date.now() - 500,
    }] }));
  });
  try {
    const s = await t.call("stop_agent", { agent_id: "ses_q" });
    assert.ok(s.text.includes(quoted), s.text);
    const lines = s.text.split("\n").filter((l) => l.includes("ses_q | status"));
    assert.equal(lines.at(-1), quoted.replace("task_id:", "agent_id:"));
  } finally {
    await t.close();
  }
});

// Cursor, Augment and Devin (harnesses that read .mcp.json)
const bgId = (text: string, re: RegExp) => re.exec(text)![1];

test("cursor, augment and devin list their tools", async () => {
  assert.deepEqual((await listShape("cursor")).map((t) => t.name), ["Task", "wait", "stop", "list", "models", "config"]);
  assert.deepEqual((await listShape("augment")).map((t) => t.name), ["agent", "get-subagent-result", "steer-subagent", "stop", "list", "models", "config"]);
  assert.deepEqual((await listShape("devin")).map((t) => t.name), ["run_subagent", "read_subagent", "stop", "list", "models", "config"]);
});

test("cursor Task in the background, then wait returns the report; resume continues the same task", async () => {
  const t = await codexSession({}, undefined, false, "cursor");
  try {
    const r = await t.call("Task", { description: "look", prompt: "look around", run_in_background: true });
    assert.equal(r.isError, false, r.text);
    const id = bgId(r.text, /task_id: ([A-Za-z0-9_-]+)/);
    const w = await t.call("wait", { task_id: id, timeout_seconds: 5 });
    assert.match(w.text, /the report/);
    assert.match(w.text, /status: completed/);
    const again = await t.call("Task", { description: "more", prompt: "and more", resume: id });
    assert.equal(again.isError, false, again.text);
    assert.match(again.text, new RegExp(`task_id: ${id}`));
    assert.equal(t.backend.prompts.at(-1)!.text, "and more");
    assert.equal(t.backend.sessions.length, 1);
    const bad = await t.call("Task", { description: "more", prompt: "x", resume: id, isolation: "worktree" });
    assert.equal(bad.isError, true);
    assert.match(bad.text, /resume continues the existing task/);
  } finally {
    await t.close();
  }
});

test("cursor Task isolation worktree runs the editor in a worktree", async () => {
  const t = await codexSession({}, undefined, true, "cursor");
  try {
    const r = await t.call("Task", { description: "edit", prompt: "edit it", subagent_type: "explore", isolation: "worktree" });
    assert.equal(r.isError, false, r.text);
    assert.equal(t.backend.prompts[0].agent, "subharness-editor");
    const wt = t.backend.sessions[0].cwd;
    assert.ok(isSubharnessWorktreePath(wt), wt);
  } finally {
    await t.close();
  }
});

test("augment agent in the background, get-subagent-result returns the report, resume and steer continue it", async () => {
  const t = await codexSession({}, undefined, false, "augment");
  try {
    const r = await t.call("agent", { prompt: "look around", description: "look", subagent_type: "plan", run_in_background: true });
    assert.equal(r.isError, false, r.text);
    assert.match(r.text, /^Agent started in background\.\nAgent ID: /);
    assert.match(r.text, /Use get-subagent-result to retrieve full results, or steer-subagent to send it messages\./);
    assert.equal(t.backend.prompts[0].agent, "subharness-reader");
    const id = bgId(r.text, /Agent ID: ([A-Za-z0-9_-]+)/);
    const g = await t.call("get-subagent-result", { agent_id: id, wait: true, timeout: 5 });
    assert.equal(g.isError, false, g.text);
    assert.match(g.text, /the report/);
    assert.match(g.text, new RegExp(`agent_id: ${id}`));
    const again = await t.call("agent", { prompt: "and more", description: "x", subagent_type: "plan", resume: id });
    assert.equal(again.isError, false, again.text);
    assert.equal(t.backend.sessions.length, 1);
    assert.equal(t.backend.prompts.at(-1)!.text, "and more");
    const s = await t.call("steer-subagent", { agent_id: id, message: "steer" });
    assert.equal(s.isError, false, s.text);
    assert.equal(t.backend.prompts.at(-1)!.text, "steer");
    const bad = await t.call("agent", { prompt: "x", description: "x", subagent_type: "general-purpose", resume: id, isolation: "worktree" });
    assert.equal(bad.isError, true);
    assert.match(bad.text, /resume continues the existing task/);
  } finally {
    await t.close();
  }
});

test("augment get-subagent-result with timeout 0 or no wait shows status at once; stop and list use agent_id", async () => {
  const t = await codexSession({}, undefined, false, "augment");
  try {
    t.backend.stepEveryMs = 20;
    const r = await t.call("agent", { prompt: "endless", description: "slow", subagent_type: "explore", run_in_background: true });
    const id = bgId(r.text, /Agent ID: ([A-Za-z0-9_-]+)/);
    for (const args of [{ agent_id: id }, { agent_id: id, wait: true, timeout: 0 }]) {
      const started = Date.now();
      const s = await t.call("get-subagent-result", args);
      assert.ok(Date.now() - started < 1000);
      assert.match(s.text, /status: running/);
    }
    assert.match((await t.call("list")).text, new RegExp(`agent_id: ${id}`));
    assert.match((await t.call("stop", { agent_id: id })).text, new RegExp(`agent_id: ${id}`));
  } finally {
    await t.close();
  }
});

test("augment agent: general-purpose with isolation worktree runs the editor in a worktree", async () => {
  const t = await codexSession({}, undefined, true, "augment");
  try {
    const r = await t.call("agent", { prompt: "edit it", description: "edit", subagent_type: "general-purpose", isolation: "worktree" });
    assert.equal(r.isError, false, r.text);
    assert.equal(t.backend.prompts[0].agent, "subharness-editor");
    assert.ok(isSubharnessWorktreePath(t.backend.sessions[0].cwd));
  } finally {
    await t.close();
  }
});

test("devin run_subagent in the background, read_subagent returns the report; resume continues it", async () => {
  const t = await codexSession({}, undefined, false, "devin");
  try {
    const r = await t.call("run_subagent", { title: "look", prompt: "look around", profile: "subagent_explore", is_background: true });
    assert.equal(r.isError, false, r.text);
    assert.match(r.text, /^Background subagent started \(agent_id=[A-Za-z0-9_-]+\)\./);
    assert.equal(t.backend.prompts[0].agent, "subharness-reader");
    const id = bgId(r.text, /agent_id=([A-Za-z0-9_-]+)/);
    const g = await t.call("read_subagent", { agent_id: id, block: true, timeout: 5 });
    assert.equal(g.isError, false, g.text);
    assert.match(g.text, /the report/);
    const again = await t.call("run_subagent", { title: "x", prompt: "and more", resume: id });
    assert.equal(again.isError, false, again.text);
    assert.equal(t.backend.sessions.length, 1);
    assert.equal(t.backend.prompts.at(-1)!.text, "and more");
    const bad = await t.call("run_subagent", { title: "x", prompt: "x", resume: id, profile: "subharness-editor" });
    assert.equal(bad.isError, true);
    assert.match(bad.text, /resume continues the existing task/);
    const now = await t.call("read_subagent", { agent_id: id });
    assert.equal(now.isError, false, now.text);
  } finally {
    await t.close();
  }
});

test("devin run_subagent with isolation worktree runs the editor in a worktree", async () => {
  const t = await codexSession({}, undefined, true, "devin");
  try {
    const r = await t.call("run_subagent", { title: "edit", prompt: "edit it", profile: "subagent_general", isolation: "worktree" });
    assert.equal(r.isError, false, r.text);
    assert.equal(t.backend.prompts[0].agent, "subharness-editor");
    assert.ok(isSubharnessWorktreePath(t.backend.sessions[0].cwd));
  } finally {
    await t.close();
  }
});

test("augment and devin read tools print the interruption note in their own words", async () => {
  const dead = execFileSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"]).toString();
  for (const [shape, tool, args, word] of [
    ["augment", "get-subagent-result", { agent_id: "ses_orphan", wait: true, timeout: 1 }, "steer-subagent resumes it"],
    ["devin", "read_subagent", { agent_id: "ses_orphan", block: true, timeout: 1 }, "run_subagent with resume resumes it"],
  ] as const) {
    const t = await codexSession({}, (stateDir) => {
      mkdirSync(stateDir, { recursive: true });
      writeFileSync(join(stateDir, "tasks.json"), JSON.stringify({ tasks: [{
        id: "ses_orphan", description: "orphaned", agent: "subharness-reader", cwd: tmpdir(), mode: "read", status: "running",
        createdAt: Date.now() - 1000, counters: { steps: 1, edits: 0, compactions: 0, nudges: 0 }, owner: Number(dead), updatedAt: Date.now() - 1000,
      }] }));
    }, false, shape);
    try {
      const o = await t.call(tool, args);
      assert.equal(o.isError, false, o.text);
      assert.ok(o.text.includes(word), `${shape}: ${o.text}`);
    } finally {
      await t.close();
    }
  }
});

test("cursor, augment and devin refuse a model on resume", async () => {
  for (const [shape, tool, base, extra] of [
    ["cursor", "Task", { description: "d", prompt: "p" }, {}],
    ["augment", "agent", { description: "d", prompt: "p", subagent_type: "explore" }, {}],
    ["devin", "run_subagent", { title: "d", prompt: "p" }, {}],
  ] as const) {
    const t = await codexSession({}, undefined, false, shape);
    try {
      const first = await t.call(tool, base);
      const id = /(?:task_id: |agent_id: |agent_id=)([A-Za-z0-9_-]+)/.exec(first.text)![1];
      const n = t.backend.prompts.length;
      const r = await t.call(tool, { ...base, ...extra, resume: id, model: "some/model" });
      assert.equal(r.isError, true, `${shape}: ${r.text}`);
      assert.match(r.text, /resume keeps the task's model; model can't change/, shape);
      assert.equal(t.backend.prompts.length, n, shape);
    } finally {
      await t.close();
    }
  }
});

test("resume of an unknown id with the editor type is refused", async () => {
  const t = await codexSession({}, undefined, true, "augment");
  try {
    const r = await t.call("agent", { prompt: "x", description: "x", subagent_type: "subharness-editor", resume: "ses_unknown" });
    assert.equal(r.isError, true, r.text);
    assert.match(r.text, /resume continues the existing task/);
  } finally {
    await t.close();
  }
});

// Antigravity
const cid = (text: string, name: string) => new RegExp(`${name}: conversation id ([A-Za-z0-9_-]+)`).exec(text)![1];

test("antigravity lists its five tools", async () => {
  assert.deepEqual((await listShape("antigravity")).map((t) => t.name), ["invoke_subagent", "send_message", "manage_subagents", "wait", "models", "config"]);
});

test("antigravity invoke_subagent starts a reader and an editor in worktree, one line per entry", async () => {
  const t = await codexSession({}, undefined, true, "antigravity");
  try {
    const r = await t.call("invoke_subagent", { Subagents: [
      { TypeName: "research", Role: "Code Reader", Prompt: "read it" },
      { TypeName: "self", Role: "Code Editor", Prompt: "edit it", Workspace: "branch" },
    ] });
    assert.equal(r.isError, false, r.text);
    const lines = r.text.split("\n");
    assert.equal(lines.length, 2);
    assert.match(lines[0], /^research: conversation id [A-Za-z0-9_-]+$/);
    assert.match(lines[1], /^self: conversation id [A-Za-z0-9_-]+$/);
    await t.call("wait", { task_id: [cid(r.text, "research"), cid(r.text, "self")], timeout_seconds: 5 });
    const agents = t.backend.prompts.map((p) => p.agent).sort();
    assert.deepEqual(agents, ["subharness-editor", "subharness-reader"]);
    assert.ok(t.backend.sessions.some((s) => isSubharnessWorktreePath(s.cwd)));
    const list = await t.call("manage_subagents", { Action: "list" });
    assert.match(list.text, /conversation id: /);
    assert.match(list.text, /Code Editor/);
  } finally {
    await t.close();
  }
});

test("antigravity invoke_subagent refuses an unknown TypeName for that entry only", async () => {
  const t = await codexSession({}, undefined, false, "antigravity");
  try {
    const r = await t.call("invoke_subagent", { Subagents: [
      { TypeName: "browser", Role: "Browser", Prompt: "x" },
      { TypeName: "research", Role: "Reader", Prompt: "look" },
    ] });
    assert.equal(r.isError, false, r.text);
    assert.match(r.text, /^browser: refused: .*"browser" is not available/);
    assert.match(r.text, /\nresearch: conversation id [A-Za-z0-9_-]+$/);
    const all = await t.call("invoke_subagent", { Subagents: [{ TypeName: "browser", Role: "Browser", Prompt: "x" }] });
    assert.equal(all.isError, true, all.text);
  } finally {
    await t.close();
  }
});

test("antigravity manage_subagents kill stops a task, passes an unknown id through, kill_all spares another window", async () => {
  const t = await codexSession({}, (stateDir) => {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, "tasks.json"), JSON.stringify({ tasks: [{
      id: "ses_other", description: "elsewhere", agent: "subharness-reader", cwd: tmpdir(), mode: "read", status: "running",
      createdAt: Date.now() - 1000, counters: { steps: 1, edits: 0, compactions: 0, nudges: 0 }, owner: process.ppid, updatedAt: Date.now() - 1000,
    }] }));
  }, false, "antigravity");
  try {
    t.backend.stepEveryMs = 10;
    const none = await t.call("manage_subagents", { Action: "kill_all" });
    assert.match(none.text, /No running subagents/);
    const r = await t.call("invoke_subagent", { Subagents: [{ TypeName: "research", Role: "Reader", Prompt: "slow task" }] });
    const id = cid(r.text, "research");
    const k = await t.call("manage_subagents", { Action: "kill", ConversationIds: [id, "ses_nope"] });
    assert.match(k.text, new RegExp(`conversation id: ${id}`));
    assert.match(k.text, /status: stopped/);
    assert.match(k.text, /ses_nope: .*unknown task id "ses_nope"/);
    const m = await t.call("send_message", { Recipient: "@children", Message: "hi" });
    assert.equal(m.isError, true);
    assert.match(m.text, /name a conversation id/);
    const r2 = await t.call("invoke_subagent", { Subagents: [{ TypeName: "research", Role: "Reader", Prompt: "slow task" }] });
    const id2 = cid(r2.text, "research");
    const all = await t.call("manage_subagents", { Action: "kill_all" });
    assert.match(all.text, new RegExp(id2));
    assert.doesNotMatch(all.text, /ses_other: /);
    assert.match((await t.call("manage_subagents", { Action: "list" })).text, /ses_other \| status: running/);
  } finally {
    await t.close();
  }
});

test("antigravity kill_all skips another window's task without calling ops.stop for it", async () => {
  const t = await codexSession({}, (stateDir) => {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, "tasks.json"), JSON.stringify({ tasks: [{
      id: "ses_other", description: "elsewhere", agent: "subharness-reader", cwd: tmpdir(), mode: "read", status: "running",
      createdAt: Date.now() - 1000, counters: { steps: 1, edits: 0, compactions: 0, nudges: 0 }, owner: process.ppid, updatedAt: Date.now() - 1000,
    }] }));
  }, false, "antigravity");
  try {
    const r = await t.call("manage_subagents", { Action: "kill_all" });
    assert.equal(r.isError, false, r.text);
    assert.match(r.text, /No running subagents/);
  } finally {
    await t.close();
  }
});

test("self is a reader name only in the antigravity shape", async () => {
  const t = await codexSession({}, undefined, false, "copilot");
  try {
    const r = await t.call("task", { description: "d", prompt: "p", agent_type: "self" });
    assert.equal(r.isError, true, r.text);
    assert.match(r.text, /subagent_type "self" is not available/);
  } finally {
    await t.close();
  }
});

test("antigravity send_message names the conversation id", async () => {
  const t = await codexSession({}, undefined, false, "antigravity");
  try {
    const r = await t.call("invoke_subagent", { Subagents: [{ TypeName: "research", Role: "Reader", Prompt: "look" }] });
    const id = cid(r.text, "research");
    await t.call("wait", { task_id: id, timeout_seconds: 5 });
    const m = await t.call("send_message", { Recipient: id, Message: "more" });
    assert.match(m.text, new RegExp(`conversation id ${id}`));
    assert.match(m.text, /wait takes it as task_id/);
  } finally {
    await t.close();
  }
});

// The tracked-symlink warning reaches every shape's spawn output.
const WARN_CALLS: [ShapeId, string, Record<string, unknown>][] = [
  ["generic", "agent", { prompt: "read", description: "read" }],
  ["gemini", "invoke_agent", { agent_name: "generalist", prompt: "read" }],
  ["cline", "spawn_agent", { systemPrompt: "s", task: "read" }],
  ["codex", "spawn_agent", { message: "read" }],
  ["copilot", "task", { description: "read", prompt: "read" }],
  ["copilot", "task", { description: "read", prompt: "read", mode: "background" }],
  ["cursor", "Task", { description: "read", prompt: "read" }],
  ["augment", "agent", { description: "read", prompt: "read", subagent_type: "explore" }],
  ["augment", "agent", { description: "read", prompt: "read", subagent_type: "explore", run_in_background: true }],
  ["devin", "run_subagent", { title: "read", prompt: "read" }],
  ["devin", "run_subagent", { title: "read", prompt: "read", is_background: true }],
  ["antigravity", "invoke_subagent", { Subagents: [{ TypeName: "research", Role: "Reader", Prompt: "read" }] }],
  ["grok", "spawn_subagent", { prompt: "read", description: "read" }],
  ["grok", "spawn_subagent", { prompt: "read", description: "read", background: false }],
];

test("every shape's spawn tool shows the tracked-symlink warning", async () => {
  for (const [shape, tool, args] of WARN_CALLS) {
    const t = await codexSession({}, undefined, true, shape);
    try {
      const git = (...a: string[]) => execFileSync("git", ["-C", t.project, ...a], { stdio: "pipe" });
      symlinkSync(tmpdir(), join(t.project, "out1"));
      git("add", ".");
      git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "link");
      const r = await t.call(tool, args);
      assert.equal(r.isError, false, `${shape} ${tool}: ${r.text}`);
      assert.match(r.text, /Warning: the project tracks symlinks that lead outside it.*out1/, `${shape} ${tool} ${JSON.stringify(args)}: ${r.text}`);
      if (shape === "codex") assert.match(JSON.parse(r.text).warning, /out1/);
    } finally {
      await t.close();
    }
  }
});

// A resume or send shows the same tracked-symlink warning as a new run (in Codex, as a JSON `warning` field).
type Call = [string, Record<string, unknown>];
const RESUME_CALLS: { shape: ShapeId; spawn: Call; wait: (id: string) => Call; resume: (id: string) => Call }[] = [
  { shape: "generic", spawn: ["agent", { prompt: "read", description: "read" }], wait: (id) => ["wait", { task_id: id, timeout_seconds: 5 }],
    resume: (id) => ["send_message", { task_id: id, message: "more" }] },
  { shape: "cursor", spawn: ["Task", { description: "read", prompt: "read" }], wait: (id) => ["wait", { task_id: id, timeout_seconds: 5 }],
    resume: (id) => ["Task", { description: "read", prompt: "more", resume: id }] },
  { shape: "codex", spawn: ["spawn_agent", { message: "read" }], wait: (id) => ["wait_agent", { targets: [id], timeout_ms: 5000 }],
    resume: (id) => ["send_input", { target: id, message: "more" }] },
  { shape: "copilot", spawn: ["task", { description: "read", prompt: "read" }], wait: (id) => ["read_agent", { agent_id: id, wait: true, timeout: 5 }],
    resume: (id) => ["write_agent", { agent_id: id, message: "more" }] },
  { shape: "augment", spawn: ["agent", { description: "read", prompt: "read", subagent_type: "explore" }],
    wait: (id) => ["get-subagent-result", { agent_id: id, wait: true, timeout: 5 }],
    resume: (id) => ["steer-subagent", { agent_id: id, message: "more" }] },
  { shape: "augment", spawn: ["agent", { description: "read", prompt: "read", subagent_type: "explore" }],
    wait: (id) => ["get-subagent-result", { agent_id: id, wait: true, timeout: 5 }],
    resume: (id) => ["agent", { description: "read", prompt: "more", subagent_type: "explore", resume: id }] },
  { shape: "devin", spawn: ["run_subagent", { title: "read", prompt: "read" }], wait: (id) => ["read_subagent", { agent_id: id, block: true, timeout: 5 }],
    resume: (id) => ["run_subagent", { title: "read", prompt: "more", resume: id }] },
  { shape: "antigravity", spawn: ["invoke_subagent", { Subagents: [{ TypeName: "research", Role: "Reader", Prompt: "read" }] }],
    wait: (id) => ["wait", { task_id: id, timeout_seconds: 5 }], resume: (id) => ["send_message", { Recipient: id, Message: "more" }] },
  { shape: "grok", spawn: ["spawn_subagent", { prompt: "read", description: "read" }],
    wait: (id) => ["get_command_or_subagent_output", { task_ids: [id], timeout_ms: 5000 }],
    resume: (id) => ["spawn_subagent", { prompt: "more", description: "read", resume_from: id }] },
];

test("every shape's resume or send tool shows the tracked-symlink warning", async () => {
  for (const c of RESUME_CALLS) {
    const t = await codexSession({}, undefined, true, c.shape);
    try {
      const git = (...a: string[]) => execFileSync("git", ["-C", t.project, ...a], { stdio: "pipe" });
      symlinkSync(tmpdir(), join(t.project, "out1"));
      git("add", ".");
      git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "link");
      const s = await t.call(...c.spawn);
      assert.equal(s.isError, false, `${c.shape} spawn: ${s.text}`);
      const id = c.shape === "codex" ? JSON.parse(s.text).agent_id as string
        : (/(?:task_id|agent_id|subagent_id)[:=] ?([A-Za-z0-9_-]+)|conversation id ([A-Za-z0-9_-]+)|Agent ID: ([A-Za-z0-9_-]+)/.exec(s.text)
          ?? assert.fail(`${c.shape} spawn gave no id: ${s.text}`)).slice(1).find(Boolean)!;
      let w = await t.call(...c.wait(id));
      for (let i = 0; i < 20 && !/completed/.test(w.text); i++) w = await t.call(...c.wait(id));
      assert.match(w.text, /completed/, `${c.shape} wait: ${w.text}`);
      const [tool, args] = c.resume(id);
      const r = await t.call(tool, args);
      assert.equal(r.isError, false, `${c.shape} ${tool}: ${r.text}`);
      assert.match(r.text, /Warning: the project tracks symlinks that lead outside it.*out1/, `${c.shape} ${tool}: ${r.text}`);
      if (tool === "steer-subagent") assert.match(r.text, /Message sent to agent [A-Za-z0-9_-]+; it is running again\. Use get-subagent-result\./);
      if (c.shape === "codex") assert.match(JSON.parse(r.text).warning, /out1/);
      else assert.match(r.text, /^Warning: /, `${c.shape} ${tool}: the warning comes before the text`);
    } finally {
      await t.close();
    }
  }
});

test("native parameters subharness can't honour are refused, naming the parameter", async () => {
  for (const [shape, tool, args, param] of [
    ["cursor", "Task", { description: "d", prompt: "p", attachments: ["a.png"] }, "attachments"],
    ["codex", "spawn_agent", { message: "p", fork_context: true }, "fork_context"],
    ["codex", "spawn_agent", { message: "p", reasoning_effort: "high" }, "reasoning_effort"],
    ["codex", "spawn_agent", { message: "p", items: [{ type: "text", text: "x" }] }, "items"],
    ["codex", "send_input", { target: "ses_x", message: "p", interrupt: true }, "interrupt"],
    ["codex", "send_input", { target: "ses_x", message: "p", items: [{ type: "text", text: "x" }] }, "items"],
  ] as const) {
    const t = await codexSession({}, undefined, false, shape);
    try {
      const r = await t.call(tool, args);
      assert.equal(r.isError, true, `${shape} ${tool}: ${r.text}`);
      assert.match(r.text, new RegExp(`${param}.*subharness can't honour`), `${shape} ${tool}: ${r.text}`);
      assert.equal(t.backend.prompts.length, 0);
    } finally {
      await t.close();
    }
  }
});

test("an unknown key is refused in a generic and a native tool, nested entries too", async () => {
  for (const [shape, tool, args] of [
    ["generic", "agent", { prompt: "p", description: "d", bogus: 1 }],
    ["codex", "spawn_agent", { message: "p", bogus: 1 }],
    ["copilot", "list_agents", { bogus: 1 }],
    ["antigravity", "invoke_subagent", { Subagents: [{ TypeName: "research", Role: "r", Prompt: "p", bogus: 1 }] }],
  ] as const) {
    const t = await codexSession({}, undefined, false, shape);
    try {
      const r = await t.call(tool, args);
      assert.equal(r.isError, true, `${shape} ${tool}: ${r.text}`);
      assert.match(r.text, /bogus/, `${shape} ${tool}: ${r.text}`);
      assert.equal(t.backend.prompts.length, 0);
    } finally {
      await t.close();
    }
  }
});

test("codex wait_agent on one failed target returns the JSON and report without isError", async () => {
  const t = await codexSession();
  try {
    t.backend.failWith = "model exploded";
    const a = JSON.parse((await t.call("spawn_agent", { message: "doomed task" })).text).agent_id;
    const r = await t.call("wait_agent", { targets: [a], timeout_ms: 5000 });
    assert.equal(r.isError, false, r.text);
    assert.deepEqual(JSON.parse(r.text.split("\n")[0]), { status: { [a]: "failed" }, timed_out: false });
    assert.match(r.text, /model exploded/);
    assert.match(r.text, /agent_id: .*status: failed/);
  } finally {
    await t.close();
  }
});

// Polling a still-running subagent reports its status; "Moved to the background" is for a foreground wait that ran out.
test("polling a running subagent says it is still running, not that it moved to the background", async () => {
  for (const [shape, spawn, read, label] of [
    ["copilot", ["task", { description: "slow", prompt: "endless task", mode: "background" }], "read_agent", "agent_id"],
    ["augment", ["agent", { description: "slow", prompt: "endless task", subagent_type: "explore", run_in_background: true }], "get-subagent-result", "agent_id"],
    ["devin", ["run_subagent", { title: "slow", prompt: "endless task", is_background: true }], "read_subagent", "agent_id"],
    ["grok", ["spawn_subagent", { prompt: "endless task", description: "slow" }], "get_command_or_subagent_output", "subagent_id"],
  ] as const) {
    const t = await codexSession({}, undefined, false, shape);
    try {
      t.backend.stepEveryMs = 20;
      const r = await t.call(...(spawn as unknown as Call));
      const id = /(?:agent_id|subagent_id)=([A-Za-z0-9_-]+)|Agent ID: ([A-Za-z0-9_-]+)/.exec(r.text)!.slice(1).find(Boolean)!;
      const args = shape === "grok" ? { task_ids: [id] } : { agent_id: id };
      const p = await t.call(read, args);
      assert.equal(p.isError, false, `${shape}: ${p.text}`);
      assert.match(p.text, new RegExp(`^Still running \\(${label}=${id}\\); call ${read} again to wait\\.\n\n${label}: ${id} \\| status: running`), `${shape}: ${p.text}`);
      assert.doesNotMatch(p.text, /Moved to the background/);
      await t.call(shape === "grok" ? "kill_command_or_subagent" : shape === "augment" ? "stop" : shape === "copilot" ? "stop_agent" : "stop",
        shape === "grok" ? { task_id: id } : { agent_id: id });
    } finally {
      await t.close();
    }
  }
});

test("copilot read_agent with wait that times out says still running", async () => {
  const t = await copilotSession();
  try {
    t.backend.stepEveryMs = 20;
    const r = await t.call("task", { description: "slow", prompt: "endless task", mode: "background" });
    const id = /agent_id=([A-Za-z0-9_-]+)/.exec(r.text)![1];
    const w = await t.call("read_agent", { agent_id: id, wait: true, timeout: 0.2 });
    assert.equal(w.isError, false, w.text);
    assert.match(w.text, new RegExp(`^Still running \\(agent_id=${id}\\); call read_agent again to wait\\.`));
    assert.doesNotMatch(w.text, /Moved to the background/);
    await t.call("stop_agent", { agent_id: id });
  } finally {
    await t.close();
  }
});

test("a foreground wait that ran out still says it moved to the background", async () => {
  const t = await copilotSession({ SUBHARNESS_FOREGROUND_SECONDS: "1" });
  try {
    t.backend.delayMs = 2500;
    const r = await t.call("task", { description: "slow", prompt: "slow task" });
    assert.match(r.text, /^Moved to the background; call read_agent with this agent_id\./);
  } finally {
    await t.close();
  }
});

test("read tools advertise the foreground limit as their max wait", async () => {
  const fg = loadConfig({}).foregroundSeconds;
  for (const [shape, tool] of [["copilot", "read_agent"], ["augment", "get-subagent-result"], ["devin", "read_subagent"]] as const) {
    const t = (await listShape(shape)).find((x) => x.name === tool)!;
    assert.ok(JSON.stringify(t).includes(`max ${fg} s`), `${shape} ${tool}: ${JSON.stringify(t)}`);
  }
});

test("codex close_agent and list_agents label ids agent_id; spawn_agent JSON names the worktree", async () => {
  const t = await codexSession({}, undefined, true);
  try {
    const j = JSON.parse((await t.call("spawn_agent", { message: "edit it", isolation: "worktree" })).text);
    assert.match(j.worktree, /worktrees/);
    await t.call("wait_agent", { targets: [j.agent_id], timeout_ms: 5000 });
    const l = await t.call("list_agents");
    assert.match(l.text, new RegExp(`agent_id: ${j.agent_id}`));
    assert.doesNotMatch(l.text, /task_id/);
    const c = await t.call("close_agent", { target: j.agent_id });
    assert.match(c.text, new RegExp(`agent_id: ${j.agent_id}`));
    assert.doesNotMatch(c.text, /task_id/);
    const plain = JSON.parse((await t.call("spawn_agent", { message: "read it" })).text);
    assert.equal(plain.worktree, undefined);
  } finally {
    await t.close();
  }
});

test("antigravity invoke_subagent keeps started entries when a later one fails with a backend error", async () => {
  const t = await codexSession({}, undefined, false, "antigravity");
  try {
    const create = t.backend.createSession.bind(t.backend);
    let n = 0;
    t.backend.createSession = async (o) => {
      if (++n === 2) throw new BackendUnavailable("opencode went away");
      return create(o);
    };
    const r = await t.call("invoke_subagent", { Subagents: [
      { TypeName: "research", Role: "One", Prompt: "look" },
      { TypeName: "generalist", Role: "Two", Prompt: "look" },
    ] });
    assert.equal(r.isError, false, r.text);
    assert.match(r.text, /^research: conversation id [A-Za-z0-9_-]+$/m);
    assert.match(r.text, /^generalist: failed: .*opencode went away/m);
    t.backend.createError = new BackendUnavailable("still gone");
    const none = await t.call("invoke_subagent", { Subagents: [{ TypeName: "research", Role: "One", Prompt: "look" }] });
    assert.equal(none.isError, true, none.text);
    assert.match(none.text, /research: failed: .*still gone/);
  } finally {
    await t.close();
  }
});

test("copilot task with mode background says it started, naming read_agent, never wait", async () => {
  const t = await copilotSession();
  try {
    t.backend.stepEveryMs = 20;
    const r = await t.call("task", { description: "slow", prompt: "endless task", mode: "background" });
    assert.equal(r.isError, false, r.text);
    assert.match(r.text, /^Background agent started \(agent_id=[A-Za-z0-9_-]+\)\./);
    assert.doesNotMatch(r.text, /Moved to the background|call wait|task_id/);
    await t.call("stop_agent", { agent_id: /agent_id[:=] ?([A-Za-z0-9_-]+)/.exec(r.text)![1] });
  } finally {
    await t.close();
  }
});

test("resume with isolation is refused", async () => {
  const t = await codexSession({}, undefined, true, "devin");
  try {
    const first = await t.call("run_subagent", { title: "d", prompt: "p" });
    const id = /agent_id: ([A-Za-z0-9_-]+)/.exec(first.text)![1];
    const n = t.backend.prompts.length;
    const r = await t.call("run_subagent", { title: "d", prompt: "more", resume: id, isolation: "worktree" });
    assert.equal(r.isError, true, r.text);
    assert.match(r.text, /resume continues the existing task; its agent and worktree can't change/);
    assert.equal(t.backend.prompts.length, n);
  } finally {
    await t.close();
  }
});

// Grok Build
test("grok lists its three native tools and models, with the native parameter names", async () => {
  const tools = await listShape("grok");
  assert.deepEqual(tools.map((t) => t.name), ["spawn_subagent", "get_command_or_subagent_output", "kill_command_or_subagent", "models", "config"]);
  const props = (n: string) => Object.keys((tools.find((t) => t.name === n)!.inputSchema as { properties: object }).properties);
  assert.deepEqual(props("spawn_subagent"), ["prompt", "description", "background", "isolation", "resume_from", "worktree", "shell", "cwd", "model"]);
  assert.deepEqual(props("get_command_or_subagent_output"), ["task_ids", "timeout_ms"]);
  assert.deepEqual(props("kill_command_or_subagent"), ["task_id"]);
});

test("grok spawn_subagent defaults to the background and the output tool returns the report", async () => {
  const t = await codexSession({}, undefined, false, "grok");
  try {
    const r = await t.call("spawn_subagent", { prompt: "look around", description: "look" });
    assert.equal(r.isError, false, r.text);
    assert.match(r.text, /Background subagent started \(subagent_id=/);
    const id = bgId(r.text, /subagent_id=([A-Za-z0-9_-]+)/);
    assert.equal(t.backend.prompts[0].agent, "subharness-reader");
    const w = await t.call("get_command_or_subagent_output", { task_ids: [id], timeout_ms: 5000 });
    assert.equal(w.isError, false, w.text);
    assert.match(w.text, /the report/);
    assert.match(w.text, new RegExp(`subagent_id: ${id} \\| status: completed`));
    // null and 0 mean status now
    const n = await t.call("get_command_or_subagent_output", { task_ids: [id], timeout_ms: null });
    assert.match(n.text, /status: completed/);
    const z = await t.call("get_command_or_subagent_output", { task_ids: [id], timeout_ms: 0 });
    assert.match(z.text, /status: completed/);
  } finally {
    await t.close();
  }
});

test("grok spawn_subagent with background false waits and returns the report", async () => {
  const t = await codexSession({}, undefined, false, "grok");
  try {
    const r = await t.call("spawn_subagent", { prompt: "look", description: "look", background: false, isolation: null });
    assert.equal(r.isError, false, r.text);
    assert.match(r.text, /the report/);
    assert.match(r.text, /subagent_id: [A-Za-z0-9_-]+ \| status: completed/);
  } finally {
    await t.close();
  }
});

test("grok foreground wait that outlasts the limit moves to the background with a hint", async () => {
  const g = await codexSession({ SUBHARNESS_FOREGROUND_SECONDS: "1" }, undefined, false, "grok");
  try {
    g.backend.delayMs = 4000;
    const r = await g.call("spawn_subagent", { prompt: "slow", description: "slow", background: false });
    assert.equal(r.isError, false, r.text);
    assert.match(r.text, /Moved to the background; call get_command_or_subagent_output with this subagent_id/);
    const id = bgId(r.text, /subagent_id: ([A-Za-z0-9_-]+)/);
    const now = await g.call("get_command_or_subagent_output", { task_ids: [id] });
    assert.match(now.text, /status: running/);
    const w = await g.call("get_command_or_subagent_output", { task_ids: [id], timeout_ms: 3_600_000 });
    assert.match(w.text, /status: running/); // capped at the foreground limit, still running
    const deadline = Date.now() + 15_000;
    let done = w;
    while (!/status: completed/.test(done.text) && Date.now() < deadline) {
      done = await g.call("get_command_or_subagent_output", { task_ids: [id], timeout_ms: 10_000 });
    }
    assert.match(done.text, /status: completed/);
  } finally {
    await g.close();
  }
});

test("grok get_command_or_subagent_output with no task_ids lists the subagents", async () => {
  const t = await codexSession({}, undefined, false, "grok");
  try {
    assert.match((await t.call("get_command_or_subagent_output", {})).text, /No subagents\./);
    const r = await t.call("spawn_subagent", { prompt: "p", description: "first one" });
    const id = bgId(r.text, /subagent_id=([A-Za-z0-9_-]+)/);
    const l = await t.call("get_command_or_subagent_output", { task_ids: [] });
    assert.match(l.text, new RegExp(`subagent_id: ${id}`));
    assert.match(l.text, /first one/);
  } finally {
    await t.close();
  }
});

test("grok get_command_or_subagent_output waits for all listed subagents", async () => {
  const t = await codexSession({}, undefined, false, "grok");
  try {
    const ids = [];
    t.backend.delayMs = 0;
    ids.push(bgId((await t.call("spawn_subagent", { prompt: "a", description: "a" })).text, /subagent_id=([A-Za-z0-9_-]+)/));
    t.backend.delayMs = 400;
    ids.push(bgId((await t.call("spawn_subagent", { prompt: "b", description: "b" })).text, /subagent_id=([A-Za-z0-9_-]+)/));
    const w = await t.call("get_command_or_subagent_output", { task_ids: ids, timeout_ms: 5000 });
    for (const id of ids) assert.match(w.text, new RegExp(`subagent_id: ${id} \\| status: completed`));
  } finally {
    await t.close();
  }
});

test("grok resume_from continues the same subagent; model, isolation and cwd are refused with it", async () => {
  const t = await codexSession({}, undefined, false, "grok");
  try {
    const first = await t.call("spawn_subagent", { prompt: "p", description: "d", background: false });
    const id = bgId(first.text, /subagent_id: ([A-Za-z0-9_-]+)/);
    const again = await t.call("spawn_subagent", { prompt: "and more", description: "d", resume_from: id });
    assert.equal(again.isError, false, again.text);
    assert.match(again.text, new RegExp(`Background subagent continued \\(subagent_id=${id}`));
    assert.equal(t.backend.prompts.at(-1)!.text, "and more");
    assert.equal(t.backend.sessions.length, 1);
    const n = t.backend.prompts.length;
    const m = await t.call("spawn_subagent", { prompt: "x", description: "d", resume_from: id, model: "some/model" });
    assert.equal(m.isError, true);
    assert.match(m.text, /resume keeps the task's model/);
    const i = await t.call("spawn_subagent", { prompt: "x", description: "d", resume_from: id, isolation: "worktree" });
    assert.equal(i.isError, true);
    assert.match(i.text, /resume continues the existing task/);
    const c = await t.call("spawn_subagent", { prompt: "x", description: "d", resume_from: id, cwd: t.project });
    assert.equal(c.isError, true);
    assert.match(c.text, /cwd can't be used with resume_from/);
    assert.equal(t.backend.prompts.length, n);
  } finally {
    await t.close();
  }
});

test("grok isolation worktree runs the editor in a worktree; cwd with it is refused", async () => {
  const t = await codexSession({}, undefined, true, "grok");
  try {
    const r = await t.call("spawn_subagent", { prompt: "edit it", description: "edit", isolation: "worktree" });
    assert.equal(r.isError, false, r.text);
    assert.match(r.text, /Worktree: /);
    assert.equal(t.backend.prompts[0].agent, "subharness-editor");
    assert.ok(isSubharnessWorktreePath(t.backend.sessions[0].cwd), t.backend.sessions[0].cwd);
    const n = t.backend.prompts.length;
    const bad = await t.call("spawn_subagent", { prompt: "x", description: "x", isolation: "worktree", cwd: t.project });
    assert.equal(bad.isError, true);
    assert.match(bad.text, /mutually exclusive/);
    assert.equal(t.backend.prompts.length, n);
    const none = await t.call("spawn_subagent", { prompt: "x", description: "x", isolation: "none", cwd: t.project });
    assert.equal(none.isError, false, none.text);
    // The run is queued behind the editor (one slot), so its prompt can arrive a moment later.
    for (let i = 0; i < 100 && t.backend.prompts.length <= n; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(t.backend.prompts.at(-1)!.agent, "subharness-reader");
  } finally {
    await t.close();
  }
});

test("grok kill_command_or_subagent stops a running subagent", async () => {
  const t = await codexSession({}, undefined, false, "grok");
  try {
    t.backend.delayMs = 5000;
    const r = await t.call("spawn_subagent", { prompt: "slow", description: "slow" });
    const id = bgId(r.text, /subagent_id=([A-Za-z0-9_-]+)/);
    const k = await t.call("kill_command_or_subagent", { task_id: id });
    assert.equal(k.isError, false, k.text);
    assert.match(k.text, new RegExp(`subagent_id: ${id} \\| status: stopped`));
  } finally {
    await t.close();
  }
});

test("grok refuses unknown keys and an out-of-range timeout_ms", async () => {
  const t = await codexSession({}, undefined, false, "grok");
  try {
    const u = await t.call("spawn_subagent", { prompt: "p", description: "d", agent_type: "explore" });
    assert.equal(u.isError, true);
    assert.match(u.text, /agent_type/);
    const o = await t.call("get_command_or_subagent_output", { task_ids: ["x"], timeout_ms: 3_600_001 });
    assert.equal(o.isError, true);
    assert.equal(t.backend.prompts.length, 0);
  } finally {
    await t.close();
  }
});

test("grok refuses an empty resume_from and any cwd with resume_from, even an empty one", async () => {
  const t = await codexSession({}, undefined, false, "grok");
  try {
    const first = await t.call("spawn_subagent", { prompt: "p", description: "d", background: false });
    const id = bgId(first.text, /subagent_id: ([A-Za-z0-9_-]+)/);
    const n = t.backend.prompts.length;
    const e = await t.call("spawn_subagent", { prompt: "x", description: "d", resume_from: "" });
    assert.equal(e.isError, true);
    assert.match(e.text, /resume_from is empty/);
    const c = await t.call("spawn_subagent", { prompt: "x", description: "d", resume_from: id, cwd: "" });
    assert.equal(c.isError, true);
    assert.match(c.text, /cwd can't be used with resume_from/);
    assert.equal(t.backend.prompts.length, n);
  } finally {
    await t.close();
  }
});

test("grok cwd selects another directory; a missing or too-broad cwd is refused before the backend", async () => {
  const t = await codexSession({}, undefined, false, "grok");
  try {
    const sub = join(t.project, "sub");
    mkdirSync(sub);
    const ok = await t.call("spawn_subagent", { prompt: "p", description: "d", cwd: sub });
    assert.equal(ok.isError, false, ok.text);
    assert.equal(realpathSync(t.backend.sessions[0].cwd), realpathSync(sub));
    const missing = await t.call("spawn_subagent", { prompt: "p", description: "d", cwd: join(t.project, "nope") });
    assert.equal(missing.isError, true);
    assert.match(missing.text, /does not exist or is not a directory/);
    const broad = await t.call("spawn_subagent", { prompt: "p", description: "d", cwd: process.env.HOME ?? homedir() });
    assert.equal(broad.isError, true, broad.text);
    assert.equal(t.backend.sessions.length, 1);
    assert.equal(t.backend.prompts.length, 1);
  } finally {
    await t.close();
  }
});

test("grok output tool: an unknown id is an error; a failed and a finished subagent together are not", async () => {
  const t = await codexSession({}, undefined, false, "grok");
  try {
    const u = await t.call("get_command_or_subagent_output", { task_ids: ["ses_unknown"] });
    assert.equal(u.isError, true, u.text);
    assert.equal(t.backend.prompts.length, 0);
    const ok = bgId((await t.call("spawn_subagent", { prompt: "a", description: "a" })).text, /subagent_id=([A-Za-z0-9_-]+)/);
    await t.call("get_command_or_subagent_output", { task_ids: [ok], timeout_ms: 5000 });
    t.backend.failWith = "boom";
    const bad = bgId((await t.call("spawn_subagent", { prompt: "b", description: "b" })).text, /subagent_id=([A-Za-z0-9_-]+)/);
    const w = await t.call("get_command_or_subagent_output", { task_ids: [ok, bad], timeout_ms: 5000 });
    assert.equal(w.isError, false, w.text);
    assert.match(w.text, new RegExp(`subagent_id: ${ok} \\| status: completed`));
    assert.match(w.text, new RegExp(`subagent_id: ${bad} \\| status: failed`));
    assert.match(w.text, /Error: .*boom/);
  } finally {
    await t.close();
  }
});

// --- role, worktree and shell (Task 6) ---

const storedOf = (t: { stateDir: string }) => JSON.parse(readFileSync(join(t.stateDir, "tasks.json"), "utf8")).tasks.reverse() as
  { agent: string; shell?: string; worktree?: { path: string } }[];

test("generic role editor needs worktree", async () => {
  const t = await codexSession({}, undefined, true, "generic");
  try {
    const r = await t.call("agent", { prompt: "edit", description: "edit", role: "editor", cwd: t.project });
    assert.equal(r.isError, true, r.text);
    assert.match(r.text, /worktree: true.*worktree: false/);
    const ok = await t.call("agent", { prompt: "edit", description: "edit", role: "editor", worktree: true, cwd: t.project });
    assert.equal(ok.isError, false, ok.text);
    assert.equal(storedOf(t)[0].agent, "subharness-editor");
    assert.match(storedOf(t)[0].worktree!.path, /worktrees/);
  } finally { await t.close(); }
});

test("generic role editor cwd; role and subagent_type that disagree are refused", async () => {
  const t = await codexSession({}, undefined, true, "generic");
  try {
    const r = await t.call("agent", { prompt: "edit", description: "edit", role: "editor", worktree: false, cwd: t.project });
    assert.equal(r.isError, false, r.text);
    assert.equal(storedOf(t)[0].agent, "subharness-editor");
    assert.equal(storedOf(t)[0].worktree, undefined);
    const bad = await t.call("agent", { prompt: "x", description: "x", role: "reader", subagent_type: "subharness-editor", cwd: t.project });
    assert.equal(bad.isError, true);
    assert.match(bad.text, /role reader.*subagent_type subharness-editor/);
    const reader = await t.call("agent", { prompt: "x", description: "x", cwd: t.project });
    assert.equal(reader.isError, false, reader.text);
    assert.equal(storedOf(t)[1].agent, "subharness-reader");
  } finally { await t.close(); }
});

test("native isolation maps to worktree true", async () => {
  const t = await codexSession({}, undefined, true);
  try {
    const j = JSON.parse((await t.call("spawn_agent", { message: "edit it", isolation: "worktree" })).text);
    assert.match(j.worktree, /worktrees/);
    assert.equal(storedOf(t)[0].agent, "subharness-editor");
  } finally { await t.close(); }
});

test("native worktree false is editor in cwd", async () => {
  const t = await codexSession({}, undefined, true);
  try {
    const j = JSON.parse((await t.call("spawn_agent", { message: "edit it", agent_type: "subharness-editor", worktree: false })).text);
    assert.equal(j.worktree, undefined);
    assert.equal(storedOf(t)[0].agent, "subharness-editor");
    // A bare worktree false on a reader-type call never widens it.
    const r = JSON.parse((await t.call("spawn_agent", { message: "look", agent_type: "explore", worktree: false })).text);
    assert.equal(r.worktree, undefined);
    assert.equal(storedOf(t)[1].agent, "subharness-reader");
    const both = await t.call("spawn_agent", { message: "x", isolation: "worktree", worktree: false });
    assert.equal(both.isError, true);
  } finally { await t.close(); }
});

test("grok none stays reader; worktree true is an editor", async () => {
  const t = await codexSession({}, undefined, true, "grok");
  try {
    const n = await t.call("spawn_subagent", { prompt: "look", description: "look", isolation: "none", worktree: false });
    assert.equal(n.isError, false, n.text);
    assert.equal(storedOf(t)[0].agent, "subharness-reader");
    const w = await t.call("spawn_subagent", { prompt: "edit", description: "edit", worktree: true });
    assert.equal(w.isError, false, w.text);
    assert.equal(storedOf(t)[1].agent, "subharness-editor");
  } finally { await t.close(); }
});

test("shell passed through", async () => {
  const t = await codexSession({}, undefined, true);
  try {
    await t.call("spawn_agent", { message: "edit it", agent_type: "subharness-editor", worktree: false, shell: "none" });
    assert.equal(storedOf(t)[0].shell, "none");
    await t.call("spawn_agent", { message: "edit it", isolation: "worktree" });
    assert.equal(storedOf(t)[1].shell, "sandbox");
    const bad = await t.call("spawn_agent", { message: "x", isolation: "worktree", shell: "bogus" });
    assert.equal(bad.isError, true);
  } finally { await t.close(); }
});

test("resume refuses new worktree or shell", async () => {
  const t = await codexSession({}, undefined, true, "devin");
  try {
    const first = await t.call("run_subagent", { title: "d", prompt: "p" });
    const id = /agent_id: ([A-Za-z0-9_-]+)/.exec(first.text)![1];
    const n = t.backend.prompts.length;
    for (const extra of [{ worktree: false }, { worktree: true }, { shell: "none" }]) {
      const r = await t.call("run_subagent", { title: "d", prompt: "more", resume: id, ...extra });
      assert.equal(r.isError, true, r.text);
      assert.match(r.text, /resume continues the existing task/);
    }
    assert.equal(t.backend.prompts.length, n);
  } finally { await t.close(); }
});

test("worktree true on a reader-type name is refused end to end, naming the editor type", async () => {
  const t = await codexSession({}, undefined, true);
  try {
    const r = await t.call("spawn_agent", { message: "look", agent_type: "explore", worktree: true });
    assert.equal(r.isError, true);
    assert.match(r.text, /subharness-editor/);
    assert.equal(t.backend.sessions.length, 0, "nothing was started");
    const ok = await t.call("spawn_agent", { message: "edit", agent_type: "explore", isolation: "worktree" });
    assert.equal(ok.isError, false, ok.text);
    assert.equal(storedOf(t)[0].agent, "subharness-editor");
  } finally { await t.close(); }
});

test("never widen: on a typeless shape (grok, cline) fields that ask for no isolation never produce an editor; only generic edits in cwd", async () => {
  const cases: [ShapeId, string, Record<string, unknown>][] = [
    ["grok", "spawn_subagent", { prompt: "p", description: "d" }],
    ["grok", "spawn_subagent", { prompt: "p", description: "d", isolation: "none", worktree: false }],
    ["grok", "spawn_subagent", { prompt: "p", description: "d", isolation: null, worktree: null, shell: "none" }],
    ["cline", "spawn_agent", { systemPrompt: "s", task: "t" }],
    ["cline", "spawn_agent", { systemPrompt: "s", task: "t", worktree: false }],
    ["cline", "spawn_agent", { systemPrompt: "s", task: "t", worktree: false, shell: "none" }],
  ];
  for (const [shape, tool, args] of cases) {
    const t = await codexSession({}, undefined, true, shape);
    try {
      const r = await t.call(tool, { ...args, ...(shape === "grok" ? { background: false } : {}) });
      assert.equal(r.isError, false, `${shape} ${JSON.stringify(args)}: ${r.text}`);
      assert.equal(storedOf(t).length, 1);
      assert.equal(storedOf(t)[0].agent, "subharness-reader", `${shape} ${JSON.stringify(args)}`);
    } finally { await t.close(); }
  }
  // isolation worktree together with worktree false is refused, not resolved either way
  for (const [shape, tool, base] of [["grok", "spawn_subagent", { prompt: "p", description: "d" }], ["cline", "spawn_agent", { systemPrompt: "s", task: "t" }]] as const) {
    const t = await codexSession({}, undefined, true, shape);
    try {
      const r = await t.call(tool, { ...base, isolation: "worktree", worktree: false });
      assert.equal(r.isError, true, r.text);
      assert.equal(t.backend.sessions.length, 0);
    } finally { await t.close(); }
  }
  // the editor in cwd comes only from the generic shape, with an explicit role and worktree false
  const g = await codexSession({}, undefined, true, "generic");
  try {
    const r = await g.call("agent", { prompt: "edit", description: "edit", role: "editor", worktree: false });
    assert.equal(r.isError, false, r.text);
    assert.equal(storedOf(g)[0].agent, "subharness-editor");
  } finally { await g.close(); }
});
