import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.ts";
import { loadConfig } from "../src/config.ts";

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
    assert.deepEqual(tools.map((t) => t.name).sort(), ["agent", "list", "models", "send_message", "stop", "wait"]);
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
