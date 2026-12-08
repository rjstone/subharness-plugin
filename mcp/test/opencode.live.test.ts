// Live tests against a real `opencode serve` (SUBHARNESS_LIVE=1). The first drives a full turn through
// the spikes' deterministic mock provider; the second tries a real free model and reports a provider
// free-limit / 429 as skipped, with the provider's message.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.ts";
import type { BackendEvent } from "../src/backend.ts";
import { OpencodeBackend } from "../src/opencode.ts";
import { pluginAgents, sessionRules } from "../src/agents.ts";
import { worktreeGitPaths } from "../src/sandbox.ts";
import { createWorktree, removeWorktree } from "../src/worktree.ts";

const LIVE = process.env.SUBHARNESS_LIVE === "1";
const skip = LIVE ? false : "set SUBHARNESS_LIVE=1 to run against a real opencode";
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "sh-live-")));
const MOCK = fileURLToPath(new URL("./mock-llm.mjs", import.meta.url));

/** Collects a session's events until idle (or the timeout), in the background. */
function collect(b: OpencodeBackend, id: string, ms: number) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ms);
  const got: BackendEvent[] = [];
  const done = (async () => {
    for await (const e of b.events(id, ac.signal)) { got.push(e); if (e.type === "idle") break; }
    clearTimeout(timer);
  })();
  return { got, done, abort: () => ac.abort() };
}

function serverRunning(port: string): boolean {
  try { return execFileSync("ps", ["-eo", "args"], { encoding: "utf8" }).split("\n").some((l) => l.includes("serve") && l.includes(`--port ${port}`)); }
  catch { return false; }
}

test("live: private opencode server, mock provider: turn, events, edit, reply, interrupt, stop", { skip, timeout: 180_000 }, async () => {
  const mod: any = await import(MOCK);
  const mock = await mod.startMock();
  const old = process.env.OPENCODE_CONFIG_CONTENT;
  process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ providers: mod.mockProvider(mock.port) });
  const agents = { "subharness-live": { description: "live test agent", mode: "subagent", system: "LIVE-AGENT",
    permissions: [{ action: "shell", resource: "*", effect: "deny" }] } };
  const cfg = loadConfig({ SUBHARNESS_STATE_DIR: tmp(), ...(process.env.SUBHARNESS_OPENCODE_BIN ? { SUBHARNESS_OPENCODE_BIN: process.env.SUBHARNESS_OPENCODE_BIN } : {}) });
  const b = new OpencodeBackend(cfg, agents);
  let port = "";
  try {
    await b.start();
    port = new URL(b.baseUrl!).port;
    const dir = tmp();
    assert.ok((await b.agents(dir)).includes("subharness-live"));
    const m1 = (await b.models(dir)).find((m) => m.id === "mock/m1");
    assert.deepEqual(m1 && { free: m1.free, variants: m1.variants }, { free: false, variants: ["fast", "deep"] });

    const id = await b.createSession({ cwd: dir, title: "live" });
    const c = collect(b, id, 60_000);
    const file = join(dir, "new.txt");
    await b.prompt(id, { text: `go\nCALL write {"path":${JSON.stringify(file)},"content":"hi"}\nTEXT live done`, agent: "subharness-live", model: "mock/m1#fast" });
    await c.done;
    assert.equal(c.got.at(-1)?.type, "idle", JSON.stringify(c.got));
    assert.equal(c.got.filter((e) => e.type === "step").length, 2, JSON.stringify(c.got));
    assert.deepEqual(c.got.filter((e) => e.type === "edit"), [{ type: "edit", path: file }]);
    assert.equal(c.got.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta).join(""), "live done");
    assert.equal(readFileSync(file, "utf8"), "hi");
    assert.equal(await b.lastReply(id), "live done");
    // the injected agent's system prompt and the variant reached the model
    const req = mock.seen.filter((r: any) => r.tools).at(-1);
    assert.ok(req.messages.some((m: any) => m.role === "system" && String(m.content).includes("LIVE-AGENT")));
    assert.equal(req.reasoning_effort, "low");

    // interrupt a slow turn
    const c2 = collect(b, id, 60_000);
    await b.prompt(id, { text: "go\nSLEEP 20000\nTEXT late", agent: "subharness-live", model: "mock/m1#fast" });
    while (!c2.got.some((e) => e.type === "step")) await new Promise((r) => setTimeout(r, 100));
    const t0 = Date.now();
    await b.interrupt(id);
    await c2.done;
    assert.equal(c2.got.at(-1)?.type, "idle");
    assert.ok(Date.now() - t0 < 15_000, "interrupt did not end the turn early");

    // a provider error becomes an error event
    const c3 = collect(b, id, 60_000);
    await b.prompt(id, { text: "go\nFAIL 400", agent: "subharness-live", model: "mock/m1" });
    await c3.done;
    assert.match((c3.got.find((e) => e.type === "error") as { message: string } | undefined)?.message ?? "", /invalid-request \(400\): mock failure/);
  } finally {
    await b.stop();
    if (old === undefined) delete process.env.OPENCODE_CONFIG_CONTENT; else process.env.OPENCODE_CONFIG_CONTENT = old;
    mock.stop();
  }
  assert.equal(serverRunning(port), false, "opencode serve still running after stop()");
  assert.ok(existsSync(join(cfg.dirs.server.XDG_DATA_HOME, "opencode", "opencode.db")), "server data is not in cfg.dirs.server.XDG_DATA_HOME");
});

test("live: a real free model answers (a free-limit / 429 is reported as skipped)", { skip, timeout: 180_000 }, async (t) => {
  const b = new OpencodeBackend(loadConfig({ SUBHARNESS_STATE_DIR: tmp(), ...(process.env.SUBHARNESS_OPENCODE_BIN ? { SUBHARNESS_OPENCODE_BIN: process.env.SUBHARNESS_OPENCODE_BIN } : {}) }), {});
  try {
    const dir = tmp();
    const free = (await b.models(dir)).filter((m) => m.free);
    const model = process.env.SUBHARNESS_LIVE_MODEL ?? free.find((m) => m.id === "opencode/big-pickle")?.id ?? free[0]?.id;
    if (!model) { t.skip("no free model in the catalog"); return; }
    const id = await b.createSession({ cwd: dir, title: "live free" });
    const c = collect(b, id, 150_000);
    await b.prompt(id, { text: "Reply with the single word OK.", agent: "build", model });
    await c.done;
    const err = c.got.find((e) => e.type === "error") as { message: string } | undefined;
    if (err && /free-limit|429|rate.?limit/i.test(err.message)) { t.skip(`${model}: ${err.message}`); return; }
    assert.equal(err, undefined, err?.message);
    assert.equal(c.got.at(-1)?.type, "idle");
    assert.ok((await b.lastReply(id)).trim().length > 0);
  } finally { await b.stop(); }
});

/** Why the OS sandbox cannot run here, or undefined when bwrap and socat work. */
function noSandbox(): string | undefined {
  if (process.platform !== "linux") return "the live sandbox test covers Linux (bwrap) only";
  for (const b of ["bwrap", "socat"]) {
    try { execFileSync("sh", ["-c", `command -v ${b}`], { stdio: "pipe" }); } catch { return `${b} is not installed`; }
  }
  try { execFileSync("bwrap", ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--", "true"], { stdio: "pipe" }); }
  catch { return "bwrap cannot create a sandbox here"; }
  return undefined;
}

test("live: the private server's shell is sandboxed: an editor in a worktree commits, writes outside fail", { skip: skip || noSandbox() || false, timeout: 300_000 }, async () => {
  const mod: any = await import(MOCK);
  const mock = await mod.startMock();
  const old = process.env.OPENCODE_CONFIG_CONTENT;
  process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ providers: mod.mockProvider(mock.port) });
  // under $HOME, not /tmp: the sandbox leaves /tmp writable
  const root = realpathSync(mkdtempSync(join(homedir(), ".sh-sbx-")));
  const repo = join(root, "repo"), outside = join(root, "outside");
  mkdirSync(repo); mkdirSync(outside);
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, stdio: "pipe", encoding: "utf8" });
  git(repo, "init", "-q");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "add", "a.txt");
  git(repo, "-c", "commit.gpgsign=false", "commit", "-qm", "init");
  const cfg = loadConfig({ SUBHARNESS_STATE_DIR: tmp(), ...(process.env.SUBHARNESS_OPENCODE_BIN ? { SUBHARNESS_OPENCODE_BIN: process.env.SUBHARNESS_OPENCODE_BIN } : {}) });
  const b = new OpencodeBackend(cfg, pluginAgents());
  const taskId = "sandboxlive0001";
  const wt = await createWorktree(repo, taskId);
  try {
    await b.start();
    assert.ok(b.sandbox);
    await b.sandbox.add(worktreeGitPaths(wt.commonDir, taskId));
    const rules = sessionRules({ shell: "sandbox", allow: [] });
    const run = async (text: string) => {
      const id = await b.createSession({ cwd: wt.path, title: "sbx", permissions: rules });
      const c = collect(b, id, 120_000);
      await b.prompt(id, { text, agent: "subharness-editor", model: "mock/m1" });
      await c.done;
      assert.equal(c.got.at(-1)?.type, "idle", JSON.stringify(c.got));
    };
    const commit = "echo b > b.txt && git add b.txt && git -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -qm sandboxed";
    await run(`go\nCALL shell ${JSON.stringify({ command: commit })}\nTEXT committed`);
    assert.equal(git(wt.path, "log", "-1", "--format=%s").trim(), "sandboxed", "the commit inside the sandbox failed");
    await run(`go\nCALL shell ${JSON.stringify({ command: `touch ${join(outside, "x")}` })}\nTEXT tried`);
    assert.equal(existsSync(join(outside, "x")), false, "the sandboxed shell wrote outside the worktree");
    // the editor's permissions allow this shell command; only the sandbox stops the write (proves it ran)
    await run(`go\nCALL shell ${JSON.stringify({ command: `touch ${join(wt.commonDir, "hooks", "sbx-probe")}` })}\nTEXT tried`);
    assert.equal(existsSync(join(wt.commonDir, "hooks", "sbx-probe")), false, "the shell wrote into .git/hooks: no sandbox");
    // opencode's plugin list shows the sandbox plugin active once a shell call has used it
    assert.deepEqual(await b.sandboxPlugin(wt.path), { state: "loaded" });
  } finally {
    await b.stop();
    if (old === undefined) delete process.env.OPENCODE_CONFIG_CONTENT; else process.env.OPENCODE_CONFIG_CONTENT = old;
    mock.stop();
    await removeWorktree(repo, wt).catch(() => {});
    rmSync(root, { recursive: true, force: true });
  }
});
