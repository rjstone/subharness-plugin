import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.ts";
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
