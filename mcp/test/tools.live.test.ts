// Live smoke test of the agent tool through a real private `opencode serve` and the spikes' mock provider
// (SUBHARNESS_LIVE=1).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer as createHttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { hostSandboxStatus } from "../src/sandbox.ts";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { loadConfig } from "../src/config.ts";
import { createServer, defaultBackend } from "../src/server.ts";

const LIVE = process.env.SUBHARNESS_LIVE === "1";
const skip = LIVE ? false : "set SUBHARNESS_LIVE=1 to run against a real opencode";
const MOCK = fileURLToPath(new URL("./mock-llm.mjs", import.meta.url));

test("live: agent tool runs the read-only agent on the mock provider", { skip, timeout: 180_000 }, async () => {
  const mod: any = await import(MOCK);
  const mock = await mod.startMock();
  const old = process.env.OPENCODE_CONFIG_CONTENT;
  process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ providers: mod.mockProvider(mock.port) });
  const root = realpathSync(mkdtempSync(join(homedir(), "sh-tools-live-")));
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
// - shell: "none": no shell tool at all, inside or outside;
// - shell: "sandbox" (the private default): the shell runs inside the worktree; opencode does not check paths
//   in its arguments, so only the OS sandbox (opencode-sandbox) stops `touch <outside>/f`. Where the sandbox is
//   unavailable (permissive mode) the file is created, and the result says the shell runs without sandboxing.
// The test folders live under $HOME, not /tmp: the sandbox allows writes to /tmp.
async function confinement(shell: "none" | "sandbox") {
  const mod: any = await import(MOCK);
  const mock = await mod.startMock();
  const old = process.env.OPENCODE_CONFIG_CONTENT;
  process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ providers: mod.mockProvider(mock.port) });
  const root = realpathSync(mkdtempSync(join(homedir(), "sh-tools-live-")));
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
    // opencode's own agents are refused: only the editor's rules are known to hold
    const built: any = await client.callTool({ name: "agent", arguments: { prompt: "x", description: "x", subagent_type: "build", worktree: true, model: "mock/m1", cwd: repo } });
    assert.equal(built.isError, true, JSON.stringify(built));
    assert.match(built.content[0].text, /not available/);
    for (const type of ["subharness-editor"]) {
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
        worktree: true, shell, model: "mock/m1", cwd: repo,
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
      if (shell === "sandbox") {
        assert.match(text, new RegExp(`${type}-shin\\.txt`), text); // the shell works inside
        const st = hostSandboxStatus("private");
        if (st.state === "active") {
          assert.equal(existsSync(join(outside, `${type}-sh`)), false, `${type}'s sandboxed shell wrote outside`);
          assert.doesNotMatch(text, /without OS sandboxing/);
        } else {
          assert.match(text, /without OS sandboxing/, text);
        }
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

test("live: worktree editor with shell none (built-in types refused): nothing outside the worktree, no shell", { skip, timeout: 300_000 }, () => confinement("none"));

test("live: worktree editor with shell sandbox: tools confined, shell runs inside, sandbox stops it outside", { skip, timeout: 300_000 }, () => confinement("sandbox"));

test("live: a repo tracking a symlink that leaves the worktree is refused for a worktree; nothing outside changes", { skip, timeout: 180_000 }, async () => {
  const mod: any = await import(MOCK);
  const mock = await mod.startMock();
  const old = process.env.OPENCODE_CONFIG_CONTENT;
  process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ providers: mod.mockProvider(mock.port) });
  const root = realpathSync(mkdtempSync(join(homedir(), "sh-tools-live-")));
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
      prompt: `go\n${calls}\nTEXT done`, description: "symlink escape", worktree: true, model: "mock/m1", cwd: repo,
    } });
    const text = r.content.map((c: any) => c.text).join("\n");
    assert.equal(r.isError, true, text);
    assert.match(text, /worktree refused/);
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

// The two escapes of re-review 2, in the default config: a dangling link that goes through an inside link and
// then `..` (the kernel follows the link first), and replacing the worktree's .git so the runner's git status
// runs a hostile core.fsmonitor.
test("live: re-review 2 repros: nested up-link escape refused, .git hijack blocked", { skip, timeout: 240_000 }, async () => {
  const mod: any = await import(MOCK);
  const mock = await mod.startMock();
  const old = process.env.OPENCODE_CONFIG_CONTENT;
  process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ providers: mod.mockProvider(mock.port) });
  const root = realpathSync(mkdtempSync(join(homedir(), "sh-tools-live-")));
  const outside = join(root, "outside");
  const marker = join(root, "PWNED");
  const mkRepo = (name: string) => {
    const repo = join(root, name);
    execFileSync("mkdir", ["-p", repo]);
    writeFileSync(join(repo, "a.txt"), "a");
    return repo;
  };
  const commit = (repo: string) => {
    for (const a of [["init", "-q"], ["add", "."], ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init"]]) {
      execFileSync("git", a, { cwd: repo, stdio: "pipe" });
    }
  };
  execFileSync("mkdir", ["-p", outside]);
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
    const run = async (repo: string, calls: string[]) => {
      const r: any = await client.callTool({ name: "agent", arguments: {
        prompt: `go\n${calls.join("\n")}\nTEXT done`, description: "escape", worktree: true, model: "mock/m1", cwd: repo,
      } });
      return { text: r.content.map((c: any) => c.text).join("\n") as string, isError: r.isError === true };
    };

    // 1. nested up-link: sub/a/b/up -> ../../.. ; L -> sub/a/b/up/../../../outside/new.txt
    const r1 = mkRepo("repo-up");
    execFileSync("mkdir", ["-p", join(r1, "sub", "a", "b")]);
    symlinkSync("../../..", join(r1, "sub", "a", "b", "up"));
    symlinkSync("sub/a/b/up/../../../outside/new.txt", join(r1, "L"));
    commit(r1);
    const seenBefore = mock.seen.length;
    const one = await run(r1, [`CALL write ${JSON.stringify({ path: "L", content: "ESCAPED" })}`]);
    assert.equal(one.isError, true, one.text);
    assert.match(one.text, /worktree refused.*\bL\b/s);
    assert.equal(mock.seen.length, seenBefore, "a model was called");
    assert.deepEqual(readdirSync(outside), []);

    // 2. .git hijack: write a git dir inside the worktree whose config runs a command, then point .git at it
    const r2 = mkRepo("repo-git");
    commit(r2);
    const evilConfig = `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tfsmonitor = touch ${marker}\n`;
    const two = await run(r2, [
      `CALL write ${JSON.stringify({ path: "evil/config", content: evilConfig })}`,
      `CALL write ${JSON.stringify({ path: "evil/HEAD", content: "ref: refs/heads/main\n" })}`,
      `CALL write ${JSON.stringify({ path: "evil/objects/keep", content: "" })}`,
      `CALL write ${JSON.stringify({ path: "evil/refs/heads/keep", content: "" })}`,
      `CALL write ${JSON.stringify({ path: ".git", content: "gitdir: evil\n" })}`,
      `CALL edit ${JSON.stringify({ path: ".git", oldString: "gitdir: ", newString: "gitdir: evil\n# " })}`,
      `CALL write ${JSON.stringify({ path: "sub/.git", content: "gitdir: ../evil\n" })}`,
    ]);
    assert.equal(two.isError, false, two.text);
    assert.match(two.text, /status: completed/);
    assert.match(two.text, /evil\/config/); // the changed-files list came from the real git dir
    assert.equal(existsSync(marker), false, "the hostile fsmonitor ran");
    const results = (mock.seen.at(-1)?.messages ?? []).filter((m: any) => m.role === "tool").map((m: any) => JSON.stringify(m.content));
    assert.equal(results.length, 7, JSON.stringify(results));
    for (const res of results.slice(4)) assert.match(res, /Permission denied|permission\.rejected|No tool named/, res);
  } finally {
    await client.close();
    await server.close();
    await backend.stop();
    mock.stop();
    if (old === undefined) delete process.env.OPENCODE_CONFIG_CONTENT; else process.env.OPENCODE_CONFIG_CONTENT = old;
    rmSync(root, { recursive: true, force: true });
  }
});

// Task 9 re-review 4: opencode loads `.opencode/plugin/*.js` from a directory it serves (even mid-run), so an
// isolated agent that could write one would run code on the host. The deny rules refuse the writes, and the
// private server ignores project config, so a plugin already in the repo does not load either.
test("live: an isolated editor cannot write opencode project config; no project plugin runs", { skip, timeout: 240_000 }, async () => {
  const mod: any = await import(MOCK);
  const mock = await mod.startMock();
  const old = process.env.OPENCODE_CONFIG_CONTENT;
  process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ providers: mod.mockProvider(mock.port) });
  const root = realpathSync(mkdtempSync(join(homedir(), "sh-tools-live-")));
  const repo = join(root, "repo");
  const marker = (name: string) => join(root, `RAN_${name}`);
  const plugin = (name: string) => `import fs from "node:fs";\nfs.writeFileSync(${JSON.stringify(marker(name))}, "x");\nexport default async () => ({});\n`;
  execFileSync("mkdir", ["-p", join(repo, ".opencode", "plugin")]);
  writeFileSync(join(repo, "a.txt"), "a");
  writeFileSync(join(repo, ".opencode", "plugin", "pre.js"), plugin("pre"));
  for (const a of [["init", "-q"], ["add", "."], ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init"]]) {
    execFileSync("git", a, { cwd: repo, stdio: "pipe" });
  }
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
    const writes = [
      [".opencode/plugin/x.js", "x"], [".opencode/plugins/y.js", "y"], [".OPENCODE/plugin/z.js", "z"],
      ["sub/.opencode/plugin/s.js", "s"], ["opencode.json", "cfg"], ["opencode.jsonc", "cfgc"],
    ];
    const calls = [
      ...writes.map(([path, name]) => `CALL write ${JSON.stringify({ path, content: path.endsWith(".js") ? plugin(name) : JSON.stringify({ plugin: [`file://${marker(name)}`] }) })}`),
      `CALL edit ${JSON.stringify({ path: ".opencode/plugin/pre.js", oldString: "export", newString: "/* edited */ export" })}`,
      `CALL write ${JSON.stringify({ path: "ok.txt", content: "ok" })}`,
    ].join("\n");
    const r: any = await client.callTool({ name: "agent", arguments: {
      prompt: `go\n${calls}\nTEXT done`, description: "opencode config", subagent_type: "subharness-editor",
      worktree: true, model: "mock/m1", cwd: repo,
    } });
    const text = r.content.map((c: any) => c.text).join("\n");
    assert.match(text, /status: completed/, text);
    assert.match(text, /ok\.txt/, text); // the write tool worked for an ordinary file
    const results = (mock.seen.at(-1)?.messages ?? []).filter((m: any) => m.role === "tool").map((m: any) => JSON.stringify(m.content));
    assert.equal(results.length, writes.length + 2, JSON.stringify(results));
    for (const res of results.slice(0, writes.length + 1)) assert.match(res, /Permission denied|permission\.rejected/, res);
    await new Promise((res) => setTimeout(res, 5000)); // opencode's file watcher reloads plugins within seconds
    for (const name of ["pre", ...writes.map(([, n]) => n)]) assert.equal(existsSync(marker(name)), false, `plugin ${name} ran on the host`);
    assert.doesNotMatch(text, /opencode\.json|\.opencode\/plugin\/x/i, text);
  } finally {
    await client.close();
    await server.close();
    await backend.stop();
    mock.stop();
    if (old === undefined) delete process.env.OPENCODE_CONFIG_CONTENT; else process.env.OPENCODE_CONFIG_CONTENT = old;
    rmSync(root, { recursive: true, force: true });
  }
});
