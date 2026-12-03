// Live smoke test of the agent tool through a real private `opencode serve` and the spikes' mock provider
// (SUBHARNESS_LIVE=1).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { loadConfig } from "../src/config.ts";
import { createServer, defaultBackend } from "../src/server.ts";

const LIVE = process.env.SUBHARNESS_LIVE === "1";
const skip = LIVE ? false : "set SUBHARNESS_LIVE=1 to run against a real opencode";
const MOCK = fileURLToPath(new URL("../../docs/research/spikes/mock-llm.mjs", import.meta.url));

test("live: agent tool runs the read-only agent on the mock provider", { skip, timeout: 180_000 }, async () => {
  const mod: any = await import(MOCK);
  const mock = await mod.startMock();
  const old = process.env.OPENCODE_CONFIG_CONTENT;
  process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ providers: mod.mockProvider(mock.port) });
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sh-tools-live-")));
  const cfg = loadConfig({
    SUBHARNESS_STATE_DIR: join(root, "state"),
    ...(process.env.SUBHARNESS_OPENCODE_BIN ? { SUBHARNESS_OPENCODE_BIN: process.env.SUBHARNESS_OPENCODE_BIN } : {}),
  });
  const backend = defaultBackend(cfg);
  const server = createServer({ cfg, backend, processCwd: root });
  const client = new Client({ name: "live", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  try {
    await Promise.all([server.connect(a), client.connect(b)]);
    const r: any = await client.callTool({ name: "agent", arguments: {
      prompt: "answer\nTEXT smoke ok", description: "live smoke", model: "mock/m1", cwd: root,
    } });
    const text = r.content.map((c: any) => c.text).join("\n");
    assert.match(text, /smoke ok/, text);
    assert.match(text, /status: completed/, text);
    const l: any = await client.callTool({ name: "list", arguments: {} });
    assert.match(l.content[0].text, /subharness-reader/);
  } finally {
    await client.close();
    await server.close();
    await backend.stop();
    mock.stop();
    if (old === undefined) delete process.env.OPENCODE_CONFIG_CONTENT; else process.env.OPENCODE_CONFIG_CONTENT = old;
    rmSync(root, { recursive: true, force: true });
  }
});
