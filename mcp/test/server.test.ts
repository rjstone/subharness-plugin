import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { chosenShape, createServer } from "../src/server.ts";
import { SHAPES } from "../src/shapes/index.ts";
import { loadConfig } from "../src/config.ts";
import { TaskRegistry } from "../src/registry.ts";
import { createWorktree } from "../src/worktree.ts";

function tempServer() {
  const dir = mkdtempSync(join(tmpdir(), "subharness-server-"));
  const server = createServer({ cfg: loadConfig({ SUBHARNESS_STATE_DIR: dir }) });
  return { server, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("server starts and lists the subagent tools", async () => {
  const { server, cleanup } = tempServer();
  const client = new Client({ name: "test", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), ["agent", "config", "list", "models", "send_message", "stop", "wait"]);
    assert.equal(client.getServerVersion()?.name, "subharness");
  } finally {
    await client.close();
    await server.close();
    cleanup();
  }
});

test("server version equals plugin.config.json version", async () => {
  const cfg = JSON.parse(readFileSync(new URL("../../plugin.config.json", import.meta.url), "utf8"));
  const { server, cleanup } = tempServer();
  const client = new Client({ name: "test", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    assert.equal(client.getServerVersion()?.version, cfg.version);
  } finally {
    await client.close();
    await server.close();
    cleanup();
  }
});

test("startup: an interrupted edit task whose worktree .git was changed is restored and marked failed", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "subharness-server-")));
  try {
    const repo = join(dir, "repo");
    mkdirSync(repo);
    writeFileSync(join(repo, "a.txt"), "a");
    for (const a of [["init", "-q"], ["add", "."], ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init"]]) {
      execFileSync("git", a, { cwd: repo, stdio: "pipe" });
    }
    const state = join(dir, "state");
    const wts = { tampered: await createWorktree(repo, state, "tampered"), intact: await createWorktree(repo, state, "intact"),
      gone: await createWorktree(repo, state, "gone") };
    const reg = TaskRegistry.load(join(state, "tasks.json"));
    for (const [id, wt] of Object.entries(wts)) {
      reg.upsert({ id, description: id, agent: "subharness-editor", cwd: repo, mode: "edit", worktree: wt, status: "running",
        createdAt: Date.now(), counters: { steps: 0, edits: 0, compactions: 0, nudges: 0 } });
    }
    const original = readFileSync(join(wts.tampered.path, ".git"));
    writeFileSync(join(wts.tampered.path, ".git"), "gitdir: evil\n");
    rmSync(wts.gone.path, { recursive: true, force: true });

    createServer({ cfg: loadConfig({ SUBHARNESS_STATE_DIR: state }) });

    const after = TaskRegistry.load(join(state, "tasks.json"));
    assert.equal(after.get("tampered")?.status, "failed");
    assert.equal(after.get("tampered")?.error, "worktree .git was modified by the subagent; restored");
    assert.deepEqual(readFileSync(join(wts.tampered.path, ".git")), original);
    assert.equal(after.get("intact")?.status, "interrupted");
    assert.equal(after.get("intact")?.error, undefined);
    assert.equal(after.get("gone")?.status, "interrupted"); // nothing to check once the worktree is removed
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function shapeServer(opts: { env?: Record<string, string>; argv?: string[]; cfgEnv?: Record<string, string> }) {
  const dir = mkdtempSync(join(tmpdir(), "subharness-server-"));
  const lines: string[] = [];
  const server = createServer({
    cfg: loadConfig({ SUBHARNESS_STATE_DIR: dir, ...opts.cfgEnv }),
    env: opts.env ?? {},
    argv: opts.argv ?? [],
    log: (line: string) => lines.push(line),
  });
  return { server, lines, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

async function connectAs(server: ReturnType<typeof createServer>, name: string) {
  const client = new Client({ name, version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

const GENERIC = ["agent", "config", "list", "models", "send_message", "stop", "wait"];

test("shape: client named codex-mcp-client with no env or setting -> codex from clientInfo", async () => {
  const { server, lines, cleanup } = shapeServer({});
  assert.equal(chosenShape(server), undefined);
  const client = await connectAs(server, "codex-mcp-client");
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(chosenShape(server), { id: "codex", source: "client" });
    if (!SHAPES.codex) assert.deepEqual(tools.map((t) => t.name).sort(), GENERIC); // until the codex shape exists
    assert.deepEqual(lines, ["subharness: tool shape codex (client)"]);
  } finally {
    await client.close();
    await server.close();
    cleanup();
  }
});

test("shape: an unknown client name -> generic (default)", async () => {
  const { server, lines, cleanup } = shapeServer({});
  const client = await connectAs(server, "mcp-test-client");
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(chosenShape(server), { id: "generic", source: "default" });
    assert.deepEqual(tools.map((t) => t.name).sort(), GENERIC);
    assert.deepEqual(lines, ["subharness: tool shape generic (default)"]);
  } finally {
    await client.close();
    await server.close();
    cleanup();
  }
});

test("shape: SUBHARNESS_CLIENT_TYPE=gemini beats clientInfo codex-mcp-client", async () => {
  const { server, lines, cleanup } = shapeServer({ cfgEnv: { SUBHARNESS_CLIENT_TYPE: "gemini" } });
  assert.deepEqual(chosenShape(server), { id: "gemini", source: "environment" });
  const client = await connectAs(server, "codex-mcp-client");
  try {
    await client.listTools();
    assert.deepEqual(chosenShape(server), { id: "gemini", source: "environment" });
    assert.deepEqual(lines, ["subharness: tool shape gemini (environment)"]);
  } finally {
    await client.close();
    await server.close();
    cleanup();
  }
});

test("shape: --client-type beats SUBHARNESS_CLIENT_TYPE and env markers; aliases work", () => {
  const { server, cleanup } = shapeServer({ argv: ["--client-type=auggie"], cfgEnv: { SUBHARNESS_CLIENT_TYPE: "gemini" },
    env: { COPILOT_PLUGIN_ROOT: "/x" } });
  try {
    assert.deepEqual(chosenShape(server), { id: "augment", source: "argument" });
  } finally {
    cleanup();
  }
});

test("shape: environment markers decide before the connection", () => {
  const { server, cleanup } = shapeServer({ env: { COPILOT_PLUGIN_ROOT: "/x", CLAUDECODE: "1" } });
  try {
    assert.deepEqual(chosenShape(server), { id: "copilot", source: "environment" });
  } finally {
    cleanup();
  }
});

test("shape: CLAUDECODE alone no longer decides; the client name does", async () => {
  const { server, cleanup } = shapeServer({ env: { CLAUDECODE: "1", GEMINI_CLI: "1" } });
  assert.equal(chosenShape(server), undefined);
  const client = await connectAs(server, "codex-mcp-client");
  try {
    await client.listTools();
    assert.deepEqual(chosenShape(server), { id: "codex", source: "client" });
  } finally {
    await client.close();
    await server.close();
    cleanup();
  }
});

for (const argv of [["--client-type"], ["--client-type", "--foo"], ["--client-type="]]) {
  test(`shape: ${argv.join(" ")} warns that it needs a value and is ignored`, () => {
    const { server, lines, cleanup } = shapeServer({ argv, cfgEnv: { SUBHARNESS_CLIENT_TYPE: "gemini" } });
    try {
      assert.deepEqual(chosenShape(server), { id: "gemini", source: "environment" });
      assert.deepEqual(lines, ["subharness: --client-type needs a value", "subharness: tool shape gemini (environment)"]);
    } finally {
      cleanup();
    }
  });
}

test("shape: --client-type nonsense warns on stderr and detection continues", async () => {
  const { server, lines, cleanup } = shapeServer({ argv: ["--client-type", "nonsense"] });
  const client = await connectAs(server, "codex-mcp-client");
  try {
    await client.listTools();
    assert.deepEqual(chosenShape(server), { id: "codex", source: "client" });
    assert.deepEqual(lines, [
      'subharness: unknown client type "nonsense", detecting instead',
      "subharness: tool shape codex (client)",
    ]);
  } finally {
    await client.close();
    await server.close();
    cleanup();
  }
});

test("shape: tools/list before initialized from an unknown client gets the generic tools, registered once", async () => {
  const { server, lines, cleanup } = shapeServer({});
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  const replies = new Map<number, JSONRPCMessage>();
  clientSide.onmessage = (m) => { if ("id" in m && typeof m.id === "number") replies.set(m.id, m); };
  await server.connect(serverSide);
  await clientSide.start();
  const reply = async (id: number) => {
    for (let i = 0; i < 100 && !replies.has(id); i++) await new Promise((r) => setTimeout(r, 5));
    return replies.get(id) as { result?: { tools?: { name: string }[] }; error?: unknown };
  };
  try {
    await clientSide.send({ jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "some-other-client", version: "1" } } });
    const init = await reply(1) as { result?: { capabilities?: { tools?: unknown } } };
    assert.deepEqual(init.result?.capabilities?.tools, { listChanged: true });
    await clientSide.send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    const listed = await reply(2);
    assert.equal(listed.error, undefined);
    assert.deepEqual(listed.result?.tools?.map((t) => t.name).sort(), GENERIC);
    assert.deepEqual(chosenShape(server), { id: "generic", source: "default" });
    await clientSide.send({ jsonrpc: "2.0", method: "notifications/initialized" }); // too late: no second set
    await clientSide.send({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} });
    const again = await reply(3);
    assert.deepEqual(again.result?.tools?.map((t) => t.name).sort(), GENERIC);
    assert.deepEqual(chosenShape(server), { id: "generic", source: "default" });
    assert.deepEqual(lines, ["subharness: tool shape generic (default)"]);
  } finally {
    await server.close();
    cleanup();
  }
});

const CODEX = ["close_agent", "config", "list_agents", "models", "send_input", "spawn_agent", "wait_agent"];

test("shape: tools/list before initialized from a known client gets its shape, registered once", async () => {
  const { server, lines, cleanup } = shapeServer({});
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  const replies = new Map<number, JSONRPCMessage>();
  clientSide.onmessage = (m) => { if ("id" in m && typeof m.id === "number") replies.set(m.id, m); };
  await server.connect(serverSide);
  await clientSide.start();
  const reply = async (id: number) => {
    for (let i = 0; i < 100 && !replies.has(id); i++) await new Promise((r) => setTimeout(r, 5));
    return replies.get(id) as { result?: { tools?: { name: string }[] }; error?: unknown };
  };
  try {
    await clientSide.send({ jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "codex-mcp-client", version: "1" } } });
    const init = await reply(1) as { result?: { capabilities?: { tools?: unknown } } };
    assert.deepEqual(init.result?.capabilities?.tools, { listChanged: true });
    await clientSide.send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    const listed = await reply(2);
    assert.equal(listed.error, undefined);
    assert.deepEqual(listed.result?.tools?.map((t) => t.name).sort(), CODEX);
    assert.deepEqual(chosenShape(server), { id: "codex", source: "client" });
    await clientSide.send({ jsonrpc: "2.0", method: "notifications/initialized" }); // too late: no second set
    await clientSide.send({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} });
    const again = await reply(3);
    assert.deepEqual(again.result?.tools?.map((t) => t.name).sort(), CODEX);
    assert.deepEqual(chosenShape(server), { id: "codex", source: "client" });
    assert.deepEqual(lines, ["subharness: tool shape codex (client)"]);
  } finally {
    await server.close();
    cleanup();
  }
});
