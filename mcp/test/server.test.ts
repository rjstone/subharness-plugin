import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.ts";

test("server starts and lists no tools", async () => {
  const server = createServer();
  const client = new Client({ name: "test", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools, []);
    assert.equal(client.getServerVersion()?.name, "subharness");
  } finally {
    await client.close();
    await server.close();
  }
});

test("server version equals plugin.config.json version", async () => {
  const cfg = JSON.parse(readFileSync(new URL("../../plugin.config.json", import.meta.url), "utf8"));
  const server = createServer();
  const client = new Client({ name: "test", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    assert.equal(client.getServerVersion()?.version, cfg.version);
  } finally {
    await client.close();
    await server.close();
  }
});
