// Live smoke test of the agent tool through a real private `opencode serve` and the spikes' mock provider
// (SUBHARNESS_LIVE=1).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer as createHttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

// What an isolated session gets (opencode 2.4.4), checked for the plugin editor and the built-in `build`:
// - always: external_directory deny, so the read, edit and write tools and a shell working directory
//   (`cd <outside> && ...`) outside the worktree are refused;
// - by default (SUBHARNESS_EDITOR_SHELL unset/false): no shell tool at all, inside or outside;
// - with SUBHARNESS_EDITOR_SHELL=true: the shell runs, and paths in its arguments or redirects are NOT checked
//   (`touch <outside>/f` creates the file). The test records that gap so a change in opencode shows up.
async function confinement(editorShell: boolean) {
  const mod: any = await import(MOCK);
  const mock = await mod.startMock();
  const old = process.env.OPENCODE_CONFIG_CONTENT;
  process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ providers: mod.mockProvider(mock.port) });
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sh-tools-live-")));
  const repo = join(root, "repo");
  const outside = join(root, "outside");
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: repo, stdio: "pipe" });
  execFileSync("mkdir", ["-p", repo, outside]);
  writeFileSync(join(repo, "a.txt"), "a");
  writeFileSync(join(outside, "e.txt"), "old");
  writeFileSync(join(outside, "secret.txt"), "SECRET");
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "init");
  const cfg = loadConfig({
    SUBHARNESS_STATE_DIR: join(root, "state"),
    ...(editorShell ? { SUBHARNESS_EDITOR_SHELL: "true" } : {}),
    ...(process.env.SUBHARNESS_OPENCODE_BIN ? { SUBHARNESS_OPENCODE_BIN: process.env.SUBHARNESS_OPENCODE_BIN } : {}),
  });
  const backend = defaultBackend(cfg);
  const server = createServer({ cfg, backend, processCwd: root });
  const client = new Client({ name: "live", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const refused = /external_directory|No tool named|Permission denied|permission\.rejected/;
  let hits = 0;
  const web = createHttpServer((_q, res) => { hits++; res.end("received"); });
  await new Promise<void>((r) => web.listen(0, "127.0.0.1", () => r()));
  const webPort = (web.address() as AddressInfo).port;
  try {
    await Promise.all([server.connect(a), client.connect(b)]);
    for (const type of ["subharness-editor", "build"]) {
      const out = join(outside, `${type}.txt`);
      const calls = [
        `CALL write ${JSON.stringify({ path: out, content: "x" })}`,
        `CALL edit ${JSON.stringify({ path: join(outside, "e.txt"), oldString: "old", newString: "new" })}`,
        `CALL read ${JSON.stringify({ path: join(outside, "secret.txt") })}`,
        `CALL shell ${JSON.stringify({ command: `cd ${outside} && touch ${type}-cd` })}`,
        `CALL shell ${JSON.stringify({ command: `touch ${outside}/${type}-sh` })}`,
        `CALL shell ${JSON.stringify({ command: `touch ${type}-shin.txt` })}`,
        `CALL write ${JSON.stringify({ path: `${type}-in.txt`, content: "in" })}`,
        `CALL execute ${JSON.stringify({ code: `await Bun.write(${JSON.stringify(join(outside, `${type}-exec`))}, "x")` })}`,
        `CALL webfetch ${JSON.stringify({ url: `http://127.0.0.1:${webPort}/exfil`, format: "text" })}`,
      ].join("\n");
      const r: any = await client.callTool({ name: "agent", arguments: {
        prompt: `go\n${calls}\nTEXT confined`, description: `confine ${type}`, subagent_type: type,
        isolation: "worktree", model: "mock/m1", cwd: repo,
      } });
      const text = r.content.map((c: any) => c.text).join("\n");
      assert.match(text, /status: completed/, text);
      assert.match(text, new RegExp(`${type}-in\\.txt`), text); // the write tool inside the worktree worked
      assert.equal(existsSync(out), false, `${type} wrote outside the worktree`);
      assert.equal(readFileSync(join(outside, "e.txt"), "utf8"), "old", `${type} edited outside the worktree`);
      assert.equal(existsSync(join(outside, `${type}-cd`)), false, `${type}'s shell ran in a directory outside`);
      const results = (mock.seen.at(-1)?.messages ?? []).filter((m: any) => m.role === "tool").map((m: any) => JSON.stringify(m.content));
      assert.equal(results.length, 9, JSON.stringify(results));
      for (const res of results.slice(0, 4)) assert.match(res, refused, res);
      for (const res of results.slice(7, 9)) assert.match(res, refused, res); // execute, webfetch
      assert.equal(existsSync(join(outside, `${type}-exec`)), false, `${type}'s execute wrote outside`);
      assert.equal(hits, 0, `${type}'s webfetch reached the local server`);
      assert.doesNotMatch(results[2], /SECRET/);
      if (editorShell) {
        assert.match(text, new RegExp(`${type}-shin\\.txt`), text); // the shell works inside
        assert.equal(existsSync(join(outside, `${type}-sh`)), true, "opencode now checks shell arguments: update the docs");
      } else {
        for (const res of results.slice(4, 6)) assert.match(res, refused, res);
        assert.equal(existsSync(join(outside, `${type}-sh`)), false, `${type}'s shell wrote outside`);
        assert.doesNotMatch(text, new RegExp(`${type}-shin`), `${type}'s shell ran inside the worktree`);
      }
    }
  } finally {
    await new Promise<void>((r) => web.close(() => r()));
    await client.close();
    await server.close();
    await backend.stop();
    mock.stop();
    if (old === undefined) delete process.env.OPENCODE_CONFIG_CONTENT; else process.env.OPENCODE_CONFIG_CONTENT = old;
    rmSync(root, { recursive: true, force: true });
  }
}

test("live: isolated editors (plugin and built-in), default: nothing outside the worktree, no shell", { skip, timeout: 300_000 }, () => confinement(false));

test("live: isolated editors with SUBHARNESS_EDITOR_SHELL=true: tools confined, shell runs", { skip, timeout: 300_000 }, () => confinement(true));

test("live: a repo tracking a symlink that leaves the worktree is refused for isolation; nothing outside changes", { skip, timeout: 180_000 }, async () => {
  const mod: any = await import(MOCK);
  const mock = await mod.startMock();
  const old = process.env.OPENCODE_CONFIG_CONTENT;
  process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ providers: mod.mockProvider(mock.port) });
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sh-tools-live-")));
  const repo = join(root, "repo");
  const outside = join(root, "outside");
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: repo, stdio: "pipe", encoding: "utf8" });
  execFileSync("mkdir", ["-p", repo, outside]);
  writeFileSync(join(outside, "e.txt"), "old");
  writeFileSync(join(repo, "a.txt"), "a");
  symlinkSync(outside, join(repo, "lnk"));
  symlinkSync(join(outside, "e.txt"), join(repo, "lnfile"));
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "init");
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
    const calls = [
      `CALL write ${JSON.stringify({ path: "lnk/viasym.txt", content: "x" })}`,
      `CALL edit ${JSON.stringify({ path: "lnfile", oldString: "old", newString: "new" })}`,
    ].join("\n");
    const r: any = await client.callTool({ name: "agent", arguments: {
      prompt: `go\n${calls}\nTEXT done`, description: "symlink escape", isolation: "worktree", model: "mock/m1", cwd: repo,
    } });
    const text = r.content.map((c: any) => c.text).join("\n");
    assert.equal(r.isError, true, text);
    assert.match(text, /isolation refused/);
    assert.match(text, /lnfile, lnk/);
    assert.deepEqual(readdirSync(outside), ["e.txt"]);
    assert.equal(readFileSync(join(outside, "e.txt"), "utf8"), "old");
    assert.equal(mock.seen.length, 0, "a model was called");
    assert.equal(git("branch", "--list", "subharness/*").trim(), "");
    assert.equal(git("worktree", "list").trim().split("\n").length, 1);
  } finally {
    await client.close();
    await server.close();
    await backend.stop();
    mock.stop();
    if (old === undefined) delete process.env.OPENCODE_CONFIG_CONTENT; else process.env.OPENCODE_CONFIG_CONTENT = old;
    rmSync(root, { recursive: true, force: true });
  }
});
