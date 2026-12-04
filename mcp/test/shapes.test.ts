import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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
      assert.match(t.name, /^[A-Za-z0-9_-]{1,29}$/, `${shape.id}: ${t.name}`);
      assert.match(t.description ?? "", /opencode/, `${shape.id}: ${t.name}`);
      assert.ok(JSON.stringify(t.inputSchema).length < 5000, `${shape.id}: ${t.name} schema too large`);
    }
  }
});

test("the generic shape lists today's six tools", async () => {
  const tools = await listShape("generic");
  assert.deepEqual(tools.map((t) => t.name), ["agent", "send_message", "wait", "stop", "list", "models"]);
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
    assert.deepEqual(mapAgentType(n, true), { subagent_type: "subharness-editor", isolation: "worktree" }, String(n));
  }
  assert.deepEqual(mapAgentType("subharness-editor", false), { subagent_type: "subharness-editor", isolation: "worktree" });
  assert.deepEqual(mapAgentType("browser_agent", false), { subagent_type: "browser_agent" });
});

test("gemini and cline list their spawn tool and the four companions", async () => {
  assert.deepEqual((await listShape("gemini")).map((t) => t.name), ["invoke_agent", "wait", "stop", "list", "models"]);
  assert.deepEqual((await listShape("cline")).map((t) => t.name), ["spawn_agent", "wait", "stop", "list", "models"]);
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
    assert.ok(wt.startsWith(join(r.stateDir, "worktrees")), `${shape}: ${wt}`);
    assert.ok(!wt.startsWith(r.project), shape);
  }
});

test("gemini's description is the first five words of the prompt", async () => {
  const r = await callShape("gemini", "invoke_agent", { agent_name: "generalist", prompt: "  one two three four five six seven " });
  assert.match(r.listText, /one two three four five(?! six)/);
  assert.doesNotMatch(r.listText, /six/);
});
