import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, mkdirSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.ts";
import {
  SandboxFile, buildSandboxConfig, sandboxFilePath, sandboxStatus, sweepSandboxFiles, worktreeGitPaths,
} from "../src/sandbox.ts";

function cfg() {
  const root = mkdtempSync(join(tmpdir(), "sbx-"));
  return loadConfig({
    SUBHARNESS_STATE_DIR: join(root, "state"),
    SUBHARNESS_CONFIG_DIR: join(root, "config"),
  });
}
const read = (c: ReturnType<typeof cfg>, id?: string) => JSON.parse(readFileSync(sandboxFilePath(c, id), "utf8"));

test("allowWrite starts with dot", () => {
  const c = buildSandboxConfig(undefined, ["/a"]) as any;
  assert.deepEqual(c.filesystem.allowWrite, [".", "/a"]);
});

test("default mode permissive", () => {
  assert.equal((buildSandboxConfig(undefined, []) as any).mode, "permissive");
});

test("user override merges shallow", () => {
  const c = buildSandboxConfig({ network: { allowedDomains: ["x"] }, mode: "enforce" }, ["/a"]) as any;
  assert.deepEqual(c.filesystem.allowWrite, [".", "/a"]);
  assert.deepEqual(c.network, { allowedDomains: ["x"] });
  assert.equal(c.mode, "enforce");
});

test("user filesystem allowWrite is appended", () => {
  const c = buildSandboxConfig({ filesystem: { allowWrite: ["/u"], denyRead: ["/s"] } }, ["/a"]) as any;
  assert.deepEqual(c.filesystem.allowWrite, [".", "/u", "/a"]);
  assert.deepEqual(c.filesystem.denyRead, ["/s"]);
});

test("worktree paths", () => {
  assert.deepEqual(worktreeGitPaths("/r/.git", "w1"), [
    "/r/.git/worktrees/w1", "/r/.git/objects", "/r/.git/refs/heads/subharness", "/r/.git/logs",
  ]);
});

test("file path under state dir", () => {
  const c = cfg();
  assert.equal(sandboxFilePath(c, "7"), join(c.dirs.state, "sandbox", "7.json"));
  assert.equal(sandboxFilePath(c), join(c.dirs.state, "sandbox", `${process.pid}.json`));
});

test("add then remove", async () => {
  const c = cfg();
  const f = new SandboxFile(c);
  await f.add(["/a", "/b"]);
  assert.deepEqual(read(c).filesystem.allowWrite, [".", "/a", "/b"]);
  await f.remove(["/a"]);
  assert.deepEqual(read(c).filesystem.allowWrite, [".", "/b"]);
  await f.remove(["/b"]);
  assert.deepEqual(read(c).filesystem.allowWrite, ["."]);
});

test("concurrent adds both kept", async () => {
  const c = cfg();
  const f = new SandboxFile(c);
  const a = f.add(["/a"]);
  const b = f.add(["/b"]);
  await Promise.all([a, b]);
  assert.deepEqual(read(c).filesystem.allowWrite, [".", "/a", "/b"]);
});

test("user override file is read; unparsable throws naming file", async () => {
  const c = cfg();
  mkdirSync(c.dirs.config, { recursive: true });
  writeFileSync(join(c.dirs.config, "sandbox.json"), JSON.stringify({ mode: "enforce" }));
  await new SandboxFile(c).add(["/a"]);
  assert.equal(read(c).mode, "enforce");
  writeFileSync(join(c.dirs.config, "sandbox.json"), "{nope");
  await assert.rejects(new SandboxFile(c).add(["/b"]), /sandbox\.json/);
});

const base = { run: () => 0, serverKind: "private" as const };
test("no socat is unavailable", () => {
  const s = sandboxStatus({ ...base, platform: "linux", which: (b) => (b === "bwrap" ? "/usr/bin/bwrap" : undefined) });
  assert.equal(s.state, "unavailable");
  assert.match((s as any).why, /socat/);
});
test("no bwrap is unavailable", () => {
  const s = sandboxStatus({ ...base, platform: "linux", which: (b) => (b === "socat" ? "/x" : undefined) });
  assert.match((s as any).why, /bwrap/);
});
test("bwrap failing is unavailable", () => {
  const s = sandboxStatus({ ...base, run: () => 1, platform: "linux", which: () => "/x" });
  assert.equal(s.state, "unavailable");
  assert.match((s as any).why, /AppArmor|userns/);
});
test("linux ok is active", () => {
  assert.deepEqual(sandboxStatus({ ...base, platform: "linux", which: () => "/x" }), { state: "active" });
});
test("darwin needs sandbox-exec", () => {
  assert.equal(sandboxStatus({ ...base, platform: "darwin", which: () => undefined }).state, "unavailable");
  assert.equal(sandboxStatus({ ...base, platform: "darwin", which: () => "/usr/bin/sandbox-exec" }).state, "active");
});
test("win32 unavailable", () => {
  assert.equal(sandboxStatus({ ...base, platform: "win32", which: () => "/x" }).state, "unavailable");
});
test("shared is not-loaded", () => {
  assert.equal(sandboxStatus({ ...base, serverKind: "shared", platform: "linux", which: () => "/x" }).state, "not-loaded");
  assert.equal(sandboxStatus({ ...base, serverKind: "url", platform: "linux", which: () => "/x" }).state, "not-loaded");
});

test("two instances keep separate files", async () => {
  const c = cfg();
  await new SandboxFile(c, "1").add(["/a"]);
  await new SandboxFile(c, "2").add(["/b"]);
  assert.deepEqual(read(c, "1").filesystem.allowWrite, [".", "/a"]);
  assert.deepEqual(read(c, "2").filesystem.allowWrite, [".", "/b"]);
});

test("dispose removes the file after pending writes", async () => {
  const c = cfg();
  const f = new SandboxFile(c, "1");
  void f.add(["/a"]);
  await f.dispose();
  assert.equal(existsSync(sandboxFilePath(c, "1")), false);
});

test("sweep removes dead pid files only", async () => {
  const c = cfg();
  await new SandboxFile(c, "11").add(["/a"]);
  await new SandboxFile(c, "22").add(["/a"]);
  writeFileSync(join(c.dirs.state, "sandbox", "notes.json"), "{}");
  sweepSandboxFiles(c, (pid) => pid === 22);
  assert.deepEqual(readdirSync(join(c.dirs.state, "sandbox")).sort(), ["22.json", "notes.json"]);
});

test("failed write leaves no tmp and keeps in-memory set", async () => {
  const c = cfg();
  const f = new SandboxFile(c, "1");
  await f.add(["/a"]);
  mkdirSync(c.dirs.config, { recursive: true });
  writeFileSync(join(c.dirs.config, "sandbox.json"), "{bad");
  await assert.rejects(f.add(["/b"]), /sandbox\.json/);
  writeFileSync(join(c.dirs.config, "sandbox.json"), "{}");
  await f.add(["/c"]);
  assert.deepEqual(read(c, "1").filesystem.allowWrite, [".", "/a", "/c"]);
  assert.deepEqual(readdirSync(join(c.dirs.state, "sandbox")), ["1.json"]);
});

test("bad user filesystem throws; allowWrite deduped", () => {
  assert.throws(() => buildSandboxConfig({ filesystem: "x" }, []), /sandbox\.json.*filesystem/);
  assert.throws(() => buildSandboxConfig({ filesystem: { allowWrite: [1] } }, []), /allowWrite/);
  assert.throws(() => buildSandboxConfig({ filesystem: { allowWrite: "x" } }, []), /allowWrite/);
  assert.deepEqual((buildSandboxConfig({ filesystem: { allowWrite: ["/a", "."] } }, ["/a", "/b"]) as any).filesystem.allowWrite, [".", "/a", "/b"]);
});

// --- the plugin load check: does the opencode-sandbox plugin actually wrap the shell? ---
import { applyPluginState, pluginLoadState, sandboxPluginInstalled } from "../src/sandbox.ts";

const act = { id: "opencode-sandbox", source: { type: "package", target: "opencode-sandbox", version: "0.7.1" }, state: { status: "active" } };
const bad = { source: { type: "package", target: "opencode-sandbox" }, state: { status: "failed", error: "Plugin failed to load", ref: "err_1" } };
const builtin = { id: "opencode.tool.shell", source: { type: "builtin" }, state: { status: "active" } };

test("plugin state: an active entry is loaded", () => {
  assert.deepEqual(pluginLoadState([builtin, act], true), { state: "loaded" });
});
test("plugin state: a failed entry is failed, with opencode's error and the install state", () => {
  const s = pluginLoadState([builtin, bad], false);
  assert.equal(s.state, "failed");
  assert.match((s as any).why, /opencode-sandbox/);
  assert.match((s as any).why, /Plugin failed to load/);
  assert.match((s as any).why, /not installed/);
  assert.doesNotMatch((pluginLoadState([bad], true) as any).why, /not installed/);
});
test("plugin state: no entry yet means pending when installed (it loads on first shell use), failed when not installed", () => {
  assert.deepEqual(pluginLoadState([builtin], true), { state: "pending" });
  assert.equal(pluginLoadState([], false).state, "failed");
  assert.match((pluginLoadState([], false) as any).why, /not installed.*npm/);
});
test("plugin state: other plugins' failures are ignored; the sandbox's own failure wins over a stale active one only when no active entry exists", () => {
  const other = { source: { type: "package", target: "some-other-plugin" }, state: { status: "failed" } };
  assert.deepEqual(pluginLoadState([other], true), { state: "pending" });
  assert.deepEqual(pluginLoadState([bad, act], true), { state: "loaded" });
});
test("applyPluginState turns an active host into not-loaded when the plugin failed; leaves other states alone", () => {
  const f = { state: "failed" as const, why: "opencode could not load the opencode-sandbox plugin" };
  const r = applyPluginState({ state: "active" }, f);
  assert.equal(r.state, "not-loaded");
  assert.equal((r as any).unconfined, true);
  assert.match((r as any).why, /opencode-sandbox/);
  assert.deepEqual(applyPluginState({ state: "active" }, { state: "pending" }), { state: "active" });
  assert.deepEqual(applyPluginState({ state: "active" }, { state: "loaded" }), { state: "active" });
  assert.deepEqual(applyPluginState({ state: "active" }, undefined), { state: "active" });
  const un = { state: "unavailable" as const, why: "no bwrap" };
  assert.deepEqual(applyPluginState(un, f), un);
});
test("sandboxPluginInstalled looks for the package inside the install cache", () => {
  const cache = mkdtempSync(join(tmpdir(), "sbx-cache-"));
  assert.equal(sandboxPluginInstalled(cache), false);
  mkdirSync(join(cache, "opencode", "npm", "opencode-sandbox@latest"), { recursive: true });
  assert.equal(sandboxPluginInstalled(cache), false, "an empty folder is what a failed install leaves");
  mkdirSync(join(cache, "opencode", "npm", "opencode-sandbox@latest", "123", "node_modules", "opencode-sandbox"), { recursive: true });
  writeFileSync(join(cache, "opencode", "npm", "opencode-sandbox@latest", "123", "node_modules", "opencode-sandbox", "package.json"), "{}");
  assert.equal(sandboxPluginInstalled(cache), true);
});
