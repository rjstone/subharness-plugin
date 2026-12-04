import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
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
