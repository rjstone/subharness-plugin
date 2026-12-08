import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { getPriority, tmpdir } from "node:os";
import { spawn } from "node:child_process";
import type { SpawnOptions } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.ts";
import type { BackendEvent } from "../src/backend.ts";
import { sandboxFilePath } from "../src/sandbox.ts";
import { OpencodeBackend, BackendUnavailable, EVENT_TYPES, mergeConfigContent, parseModel, PRIVATE_SETTINGS } from "../src/opencode.ts";
import { startFake, scriptedTurn } from "./fake-opencode.ts";
import type { Fake } from "./fake-opencode.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "sh-oc-"));
const FAKE = fileURLToPath(new URL("./fake-opencode.ts", import.meta.url));

/** A fake `opencode` executable that runs fake-opencode.ts under this node. */
function fakeBin(): string {
  const f = join(tmp(), "opencode");
  writeFileSync(f, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`);
  chmodSync(f, 0o755);
  return f;
}

function urlBackend(fake: Fake, extra: Record<string, unknown> = {}, env: Record<string, string> = {}) {
  const cfg = loadConfig({ SUBHARNESS_SERVER: `http://opencode:pw@127.0.0.1:${fake.port}`, SUBHARNESS_STATE_DIR: tmp(), ...env });
  const b = new OpencodeBackend(cfg, extra);
  b.settleMs = 10; // the gap between reads while the provider lists settle (500 ms for real)
  return b;
}

/** Running (not exited, and not a zombie waiting for a reaper). */
function alive(pid: number): boolean {
  try { process.kill(pid, 0); } catch { return false; }
  try { return readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]?.[0] !== "Z"; } catch { return true; }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("parseModel splits provider, model and variant", () => {
  assert.deepEqual(parseModel("opencode/big-pickle"), { providerID: "opencode", id: "big-pickle" });
  assert.deepEqual(parseModel("acme/paid-1#high"), { providerID: "acme", id: "paid-1", variant: "high" });
  assert.deepEqual(parseModel("openrouter/meta/llama-4"), { providerID: "openrouter", id: "meta/llama-4" });
  assert.throws(() => parseModel("no-slash"), /provider\/model/);
});

test("url mode: session, prompt, events, lastReply and interrupt use the recorded routes", async () => {
  const fake = await startFake({ password: "pw", onPrompt: (f, id) => scriptedTurn(f, id, "/w/new.txt") });
  const b = urlBackend(fake);
  try {
    await b.start();
    assert.equal(b.baseUrl, `http://127.0.0.1:${fake.port}`);
    const id = await b.createSession({ cwd: "/w", title: "t1" });
    const create = fake.requests.find((r) => r.method === "POST" && r.path === "/api/session");
    assert.deepEqual(create?.body, { title: "t1", location: { directory: "/w" } });
    // catalog of /w was polled until loaded (first call is empty)
    const modelGets = fake.requests.filter((r) => r.path === "/api/model" && r.query.get("location[directory]") === "/w");
    assert.ok(modelGets.length >= 2, `polled ${modelGets.length} times`);

    const ac = new AbortController();
    const got: BackendEvent[] = [];
    const done = (async () => { for await (const e of b.events(id, ac.signal)) { got.push(e); if (e.type === "idle") ac.abort(); } })();
    // an event of another session must not show up
    await b.prompt(id, { text: "do it", agent: "general", model: "mock/m1#deep" });
    fake.emit("session.step.started", { sessionID: "other" });
    await done;

    const after = fake.requests.slice(fake.requests.indexOf(create!) + 1).filter((r) => r.method === "POST");
    assert.deepEqual(after.map((r) => [r.path, r.body]), [
      [`/api/session/${id}/agent`, { agent: "general" }],
      [`/api/session/${id}/model`, { model: { providerID: "mock", id: "m1", variant: "deep" } }],
      [`/api/session/${id}/prompt`, { text: "do it" }],
    ]);
    const ev = fake.requests.find((r) => r.path === "/api/event");
    assert.ok(ev && ev.query.getAll("types").includes("session.text.delta"));
    assert.deepEqual(got, [
      { type: "turn_started" }, { type: "step" }, { type: "edit", path: "/w/new.txt" }, { type: "step" },
      { type: "text", delta: "final " }, { type: "text", delta: "answer" }, { type: "idle" },
    ]);
    assert.equal(await b.lastReply(id), "final answer");

    // same agent and model again: no session update, prompt only
    const before = fake.requests.length;
    await b.prompt(id, { text: "again", agent: "general", model: "mock/m1#deep" });
    assert.deepEqual(fake.requests.slice(before).filter((r) => r.method === "POST").map((r) => r.path), [`/api/session/${id}/prompt`]);

    await b.interrupt(id);
    assert.equal(fake.requests.at(-1)?.path, `/api/session/${id}/interrupt`);
    assert.equal(fake.requests.at(-1)?.method, "POST");
    // basic auth from the URL's user info was sent (the fake answers 401 otherwise)
  } finally { await b.stop(); await fake.stop(); }
});

test("a call opencode accepts but never answers fails after SUBHARNESS_HTTP_TIMEOUT_MS; the event stream has no such limit", async () => {
  // POST .../interrupt is accepted and never answered.
  const fake = await startFake({ password: "pw", extraRoutes: (req) => req.path.endsWith("/interrupt") });
  const b = urlBackend(fake, {}, { SUBHARNESS_HTTP_TIMEOUT_MS: "300" });
  try {
    const id = await b.createSession({ cwd: "/w", title: "t" });
    const ac = new AbortController();
    const got: BackendEvent[] = [];
    const done = (async () => { for await (const e of b.events(id, ac.signal)) { got.push(e); ac.abort(); } })();
    const started = Date.now();
    await assert.rejects(b.interrupt(id), (e: Error) => {
      assert.ok(e instanceof BackendUnavailable, String(e));
      assert.match(e.message, /did not answer POST \/api\/session\/.*\/interrupt within 0\.3 s.*SUBHARNESS_HTTP_TIMEOUT_MS/);
      return true;
    });
    assert.ok(Date.now() - started < 3000);
    await sleep(500); // longer than the timeout: the stream must still be open
    fake.emit("session.step.started", { sessionID: id });
    await done;
    assert.deepEqual(got, [{ type: "step" }]);
  } finally { await b.stop(); await fake.stop(); }
});

test("sessionDirectory reads a session's location (an unknown session rejects); setSessionPermissions patches the session", async () => {
  const fake = await startFake({ password: "pw" });
  const b = urlBackend(fake);
  try {
    const id = await b.createSession({ cwd: "/w/sub", title: "t" });
    assert.equal(await b.sessionDirectory(id), "/w/sub");
    await assert.rejects(b.sessionDirectory("ses_nope"), /HTTP 404/);
    const rules = [{ action: "shell", resource: "*", effect: "deny" as const }];
    await b.setSessionPermissions(id, rules);
    const patch = fake.requests.find((r) => r.method === "PATCH");
    assert.deepEqual([patch?.path, patch?.body], [`/api/session/${id}`, { permissions: rules }]);
  } finally { await b.stop(); await fake.stop(); }
});

test("prompt rejects an unknown agent, model or variant before calling the server", async () => {
  const fake = await startFake({ password: "pw" });
  const b = urlBackend(fake);
  try {
    const id = await b.createSession({ cwd: "/w", title: "t" });
    await assert.rejects(b.prompt(id, { text: "x", agent: "nope" }), /unknown agent "nope".*general/);
    await assert.rejects(b.prompt(id, { text: "x", agent: "build", model: "acme/none" }), /unknown model "acme\/none"/);
    await assert.rejects(b.prompt(id, { text: "x", agent: "build", model: "acme/paid-1#low" }), /variant "low".*high/);
    assert.equal(fake.requests.filter((r) => r.path.endsWith("/prompt")).length, 0);
  } finally { await b.stop(); await fake.stop(); }
});

test("execution.failed becomes an error event then idle", async () => {
  const fake = await startFake({
    password: "pw",
    onPrompt: (f, id) => {
      f.emit("session.compaction.started", { sessionID: id, reason: "auto" });
      f.emit("session.execution.failed", { sessionID: id, error: { type: "provider.free-limit", message: "Free limit reached", status: 429 } });
    },
  });
  const b = urlBackend(fake);
  try {
    const id = await b.createSession({ cwd: "/w", title: "t" });
    const ac = new AbortController();
    const got: BackendEvent[] = [];
    const done = (async () => { for await (const e of b.events(id, ac.signal)) { got.push(e); if (e.type === "idle") ac.abort(); } })();
    await b.prompt(id, { text: "x", agent: "build" });
    await done;
    assert.deepEqual(got, [
      { type: "compaction" },
      { type: "error", message: "provider.free-limit (429): Free limit reached" },
      { type: "idle" },
    ]);
  } finally { await b.stop(); await fake.stop(); }
});

test("inbox.delivered also marks the start of the run's turn", async () => {
  const fake = await startFake({
    password: "pw",
    onPrompt: (f, id) => { f.emit("session.inbox.delivered", { sessionID: id }); f.emit("session.step.started", { sessionID: id }); },
  });
  const b = urlBackend(fake);
  try {
    const id = await b.createSession({ cwd: "/w", title: "t" });
    const ac = new AbortController();
    const got: BackendEvent[] = [];
    const done = (async () => { for await (const e of b.events(id, ac.signal)) { got.push(e); if (e.type === "step") ac.abort(); } })();
    await b.prompt(id, { text: "x", agent: "build" });
    await done;
    assert.deepEqual(got, [{ type: "turn_started" }, { type: "step" }]);
  } finally { await b.stop(); await fake.stop(); }
});

test("models() marks free models; agents() leaves hidden ones out", async () => {
  const fake = await startFake({ password: "pw", lazyCalls: 3 });
  const b = urlBackend(fake);
  try {
    assert.deepEqual(await b.models(), [
      { id: "opencode/big-pickle", provider: "opencode", name: "Big Pickle", free: true, variants: [] },
      { id: "acme/paid-1", provider: "acme", name: "Paid", free: false, variants: ["high"] },
      { id: "mock/m1", provider: "mock", name: "Mock 1", free: false, variants: ["fast", "deep"] },
    ]);
    assert.deepEqual(await b.agents(), ["build", "general"]);
  } finally { await b.stop(); await fake.stop(); }
});

test("an unreachable URL makes start() reject with BackendUnavailable naming the URL", async () => {
  const fake = await startFake();
  const port = fake.port;
  await fake.stop();
  const cfg = loadConfig({ SUBHARNESS_SERVER: `http://127.0.0.1:${port}`, SUBHARNESS_STATE_DIR: tmp() });
  const b = new OpencodeBackend(cfg, {});
  await assert.rejects(b.start(), (e: unknown) => e instanceof BackendUnavailable && e.message.includes(`http://127.0.0.1:${port}`));
});

test("shared mode reads the service registration file; missing file is BackendUnavailable", async () => {
  const fake = await startFake({ password: "sp" });
  const state = tmp();
  const old = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = state;
  try {
    const cfg = loadConfig({ SUBHARNESS_SERVER: "shared", SUBHARNESS_STATE_DIR: tmp() });
    await assert.rejects(new OpencodeBackend(cfg, {}).start(), (e: unknown) => e instanceof BackendUnavailable && /service\.json/.test(e.message));
    mkdirSync(join(state, "opencode"), { recursive: true });
    writeFileSync(join(state, "opencode", "service.json"), JSON.stringify({ url: fake.url, password: "sp", pid: 1, version: "2.4.4" }));
    const b = new OpencodeBackend(cfg, {});
    await b.start();
    assert.equal(b.baseUrl, fake.url);
    assert.deepEqual(await b.agents(), ["build", "general"]);
    await b.stop();
  } finally {
    if (old === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = old;
    await fake.stop();
  }
});

test("private mode: a missing opencode binary is BackendUnavailable naming SUBHARNESS_OPENCODE_BIN", async () => {
  for (const low of ["true", "false"]) {
    const cfg = loadConfig({ SUBHARNESS_OPENCODE_BIN: join(tmp(), "no-such-opencode"), SUBHARNESS_STATE_DIR: tmp(), SUBHARNESS_LOW_PRIORITY: low });
    const b = new OpencodeBackend(cfg, {});
    await assert.rejects(b.start(), (e: unknown) => e instanceof BackendUnavailable && e.message.includes("SUBHARNESS_OPENCODE_BIN"));
    await b.stop();
  }
});

test("private mode: a binary that exits at once is BackendUnavailable naming SUBHARNESS_OPENCODE_BIN", async () => {
  const f = join(tmp(), "opencode");
  writeFileSync(f, "#!/bin/sh\necho boom >&2\nexit 3\n");
  chmodSync(f, 0o755);
  const b = new OpencodeBackend(loadConfig({ SUBHARNESS_OPENCODE_BIN: f, SUBHARNESS_STATE_DIR: tmp() }), {});
  await assert.rejects(b.start(), (e: unknown) => e instanceof BackendUnavailable && e.message.includes("SUBHARNESS_OPENCODE_BIN") && e.message.includes("boom"));
});

test("private mode: two backends get their own port and state dir; env, agents and priority are set; stop() kills the group", async () => {
  const bin = fakeBin();
  const [s1, s2] = [tmp(), tmp()];
  const oldContent = process.env.OPENCODE_CONFIG_CONTENT;
  process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ providers: { p: {} }, agents: { mine: { mode: "subagent" }, "subharness-reader": { mode: "primary" } } });
  const agents = { "subharness-reader": { mode: "subagent", permissions: [{ action: "shell", resource: "*", effect: "deny" }] } };
  const calls: { cmd: string; args: readonly string[]; detached?: boolean }[] = [];
  const spawnImpl = ((cmd: string, args: readonly string[], opts: SpawnOptions) => {
    calls.push({ cmd, args, detached: opts.detached });
    return spawn(cmd, args, opts);
  }) as typeof spawn;
  const c1 = loadConfig({ SUBHARNESS_OPENCODE_BIN: bin, SUBHARNESS_STATE_DIR: s1 });
  const c2 = loadConfig({ SUBHARNESS_OPENCODE_BIN: bin, SUBHARNESS_STATE_DIR: s2, SUBHARNESS_LOW_PRIORITY: "false" });
  const b1 = new OpencodeBackend(c1, agents, spawnImpl);
  const b2 = new OpencodeBackend(c2, {});
  const oldConfig = process.env.OPENCODE_CONFIG;
  process.env.OPENCODE_CONFIG = "/user/own.json"; // ours replaces it for the private server
  try {
    await Promise.all([b1.start(), b1.start(), b2.start()]); // start is idempotent
    assert.ok(b1.baseUrl && b2.baseUrl);
    assert.notEqual(new URL(b1.baseUrl).port, new URL(b2.baseUrl).port);

    const env1 = await (await fetch(b1.baseUrl + "/fake/env")).json();
    const env2 = await (await fetch(b2.baseUrl + "/fake/env")).json();
    for (const [env, c] of [[env1, c1], [env2, c2]] as const) {
      assert.equal(env.XDG_DATA_HOME, c.dirs.server.XDG_DATA_HOME);
      assert.equal(env.XDG_STATE_HOME, c.dirs.server.XDG_STATE_HOME);
      assert.equal(env.XDG_CACHE_HOME, c.dirs.server.XDG_CACHE_HOME);
      assert.equal(env.OPENCODE_CONFIG, join(c.dirs.config, "opencode.json"));
      assert.equal(env.XDG_CONFIG_HOME, process.env.XDG_CONFIG_HOME);
      assert.equal(env.hasPassword, true);
      assert.equal(env.OPENCODE_DISABLE_PROJECT_CONFIG, "1"); // no project .opencode plugins or opencode.json
      assert.equal(env.OPENCODE_CONFIG_PROJECT_DISABLE, "1");
      assert.deepEqual(env.args.slice(0, 3), ["serve", "--hostname", "127.0.0.1"]);
    }
    // ours win for our ids; the user's other content is kept
    assert.deepEqual(JSON.parse(env1.OPENCODE_CONFIG_CONTENT), {
      providers: { p: {} }, formatter: false, lsp: false, plugins: ["opencode-sandbox"], agents: { mine: { mode: "subagent" }, ...agents },
    });
    // no agents to add: the user's content plus the private server's settings (no formatters, no LSP)
    assert.deepEqual(JSON.parse(env2.OPENCODE_CONFIG_CONTENT), { ...JSON.parse(process.env.OPENCODE_CONFIG_CONTENT!), formatter: false, lsp: false, plugins: ["opencode-sandbox"] });
    assert.equal(calls.length, 1);
    assert.deepEqual([calls[0].cmd, ...calls[0].args.slice(0, 4)], ["nice", "-n", "19", bin, "serve"]);
    assert.equal(calls[0].detached, true);
    assert.equal(getPriority(env1.pid), 19);
    assert.equal(getPriority(env2.pid), getPriority(process.pid));
    // the API needs the password the backend chose
    assert.equal((await fetch(b1.baseUrl + "/api/info")).status, 401);
    assert.deepEqual(await b1.agents(), ["build", "general", "mine", "subharness-reader"]);

    await b1.stop();
    assert.equal(alive(env1.pid), false, "server still running");
    for (let i = 0; i < 20 && alive(env1.sleeperPid); i++) await sleep(50);
    assert.equal(alive(env1.sleeperPid), false, "grandchild still running");
    assert.equal(alive(env2.pid), true);
    // start after stop spawns a fresh server
    await b1.start();
    const env3 = await (await fetch(b1.baseUrl + "/fake/env")).json();
    assert.notEqual(env3.pid, env1.pid);
  } finally {
    if (oldContent === undefined) delete process.env.OPENCODE_CONFIG_CONTENT; else process.env.OPENCODE_CONFIG_CONTENT = oldContent;
    if (oldConfig === undefined) delete process.env.OPENCODE_CONFIG; else process.env.OPENCODE_CONFIG = oldConfig;
    await b1.stop();
    await b2.stop();
  }
});

test("private mode: opencode gets only the allowlisted environment (plus SUBHARNESS_PASS_ENV)", async () => {
  const bin = fakeBin();
  const planted = { CLAUDE_CODE_TEST_SECRET: "s", FOO_TOKEN: "f", SUBHARNESS_TEST_SETTING: "x", TEST_PROVIDER_API_KEY: "k" };
  const old = Object.fromEntries(Object.keys(planted).map((k) => [k, process.env[k]]));
  Object.assign(process.env, planted);
  let spawnedEnv: NodeJS.ProcessEnv | undefined;
  const spawnImpl = ((cmd: string, args: readonly string[], opts: SpawnOptions) => {
    spawnedEnv = opts.env;
    return spawn(cmd, args, opts);
  }) as typeof spawn;
  const b1 = new OpencodeBackend(loadConfig({ SUBHARNESS_OPENCODE_BIN: bin, SUBHARNESS_STATE_DIR: tmp() }), {}, spawnImpl);
  const b2 = new OpencodeBackend(loadConfig({ SUBHARNESS_OPENCODE_BIN: bin, SUBHARNESS_STATE_DIR: tmp(), SUBHARNESS_PASS_ENV: "FOO_TOKEN" }), {});
  try {
    await b1.start();
    await b2.start();
    assert.equal(spawnedEnv?.CLAUDE_CODE_TEST_SECRET, undefined);
    const e1 = await (await fetch(b1.baseUrl + "/fake/env")).json();
    const e2 = await (await fetch(b2.baseUrl + "/fake/env")).json();
    for (const k of ["CLAUDE_CODE_TEST_SECRET", "FOO_TOKEN", "SUBHARNESS_TEST_SETTING"]) assert.ok(!e1.envKeys.includes(k), k);
    for (const k of ["PATH", "TEST_PROVIDER_API_KEY", "XDG_DATA_HOME", "OPENCODE_DISABLE_PROJECT_CONFIG"]) assert.ok(e1.envKeys.includes(k), k);
    assert.ok(e2.envKeys.includes("FOO_TOKEN"));
    assert.ok(!e2.envKeys.includes("CLAUDE_CODE_TEST_SECRET"));
  } finally {
    for (const [k, v] of Object.entries(old)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    await b1.stop();
    await b2.stop();
  }
});

test("private mode: backends on the same stateDir share the state dir, get their own ports, and see earlier sessions after a restart", async () => {
  const bin = fakeBin();
  const state = tmp();
  const cfg = loadConfig({ SUBHARNESS_OPENCODE_BIN: bin, SUBHARNESS_STATE_DIR: state, SUBHARNESS_LOW_PRIORITY: "false" });
  const a = new OpencodeBackend(cfg, {});
  const b = new OpencodeBackend(cfg, {});
  const c = new OpencodeBackend(cfg, {});
  try {
    await Promise.all([a.start(), b.start()]);
    assert.notEqual(new URL(a.baseUrl!).port, new URL(b.baseUrl!).port);
    await b.stop();

    const id = await a.createSession({ cwd: "/w", title: "survives" });
    assert.equal((await fetch(`${a.baseUrl}/fake/reply?session=${id}&text=before%20restart`)).status, 204);
    assert.equal(await a.lastReply(id), "before restart");
    await a.stop();

    await c.start(); // a new server (as after an MCP server restart) on the same state dir
    assert.equal(await c.lastReply(id), "before restart");
  } finally { await a.stop(); await b.stop(); await c.stop(); }
});

test("private mode: a server that dies is respawned on the next call; a failed respawn names SUBHARNESS_OPENCODE_BIN", async () => {
  const bin = fakeBin();
  const b = new OpencodeBackend(loadConfig({ SUBHARNESS_OPENCODE_BIN: bin, SUBHARNESS_STATE_DIR: tmp(), SUBHARNESS_LOW_PRIORITY: "false" }), {});
  try {
    const id = await b.createSession({ cwd: "/w", title: "t" });
    const first = await (await fetch(b.baseUrl + "/fake/env")).json();
    process.kill(first.pid, "SIGKILL");
    for (let i = 0; i < 100 && b.baseUrl !== undefined; i++) await sleep(20);
    assert.equal(b.baseUrl, undefined, "the backend did not notice the exit");

    assert.deepEqual(await b.agents(), ["build", "general"]); // respawned
    const second = await (await fetch(b.baseUrl + "/fake/env")).json();
    assert.notEqual(second.pid, first.pid);
    assert.equal(await b.lastReply(id), ""); // the session is still known (same state dir)

    process.kill(second.pid, "SIGKILL");
    for (let i = 0; i < 100 && b.baseUrl !== undefined; i++) await sleep(20);
    writeFileSync(bin, "#!/bin/sh\necho broken >&2\nexit 1\n");
    await assert.rejects(b.agents(), (e: unknown) => e instanceof BackendUnavailable && e.message.includes("SUBHARNESS_OPENCODE_BIN"));
  } finally { await b.stop(); }
});

test("the private server's injected config turns formatters and LSP servers off and keeps the user's other keys", () => {
  assert.deepEqual(PRIVATE_SETTINGS, { formatter: false, lsp: false });
  const out = JSON.parse(mergeConfigContent(JSON.stringify({ providers: { p: {} }, formatter: { prettier: {} }, agents: { mine: {} } }), { ours: { mode: "subagent" } }, PRIVATE_SETTINGS)!);
  assert.deepEqual(out, { providers: { p: {} }, formatter: false, lsp: false, agents: { mine: {}, ours: { mode: "subagent" } } });
  assert.deepEqual(JSON.parse(mergeConfigContent(undefined, {}, PRIVATE_SETTINGS)!), { formatter: false, lsp: false, agents: {} });
  assert.equal(mergeConfigContent("x", {}), "x"); // nothing to add: left alone
});

test("private config lists plugin: opencode-sandbox is added once and a user's own plugins are kept", () => {
  const out = JSON.parse(mergeConfigContent(JSON.stringify({ plugins: ["mine", "opencode-sandbox"] }), {}, PRIVATE_SETTINGS, ["opencode-sandbox"])!);
  assert.deepEqual(out.plugins, ["mine", "opencode-sandbox"]);
  assert.deepEqual(JSON.parse(mergeConfigContent(undefined, {}, {}, ["opencode-sandbox"])!).plugins, ["opencode-sandbox"]);
  assert.equal(JSON.parse(mergeConfigContent(JSON.stringify({ plugins: ["x"] }), { a: {} })!).plugins[0], "x"); // no plugins to add: theirs untouched
});

test("private env sets sandbox path: OPENCODE_SANDBOX_CONFIG_PATH is this process's file; OPENCODE_SANDBOX_CONFIG never passes; stop() deletes the file", async () => {
  const bin = fakeBin();
  const planted: Record<string, string> = { OPENCODE_SANDBOX_CONFIG: '{"mode":"off"}', OPENCODE_SANDBOX_CONFIG_PATH: "/elsewhere", OPENCODE_DISABLE_SANDBOX: "1", OPENCODE_SANDBOX_FOO: "x",
    // lowercase and mixed case spellings (case-insensitive environments such as Windows read them the same)
    opencode_disable_sandbox: "1", Opencode_Sandbox_Config: '{"mode":"off"}', opencode_sandbox_config_path: "/elsewhere" };
  const saved = Object.fromEntries(Object.keys(planted).map((k) => [k, process.env[k]]));
  Object.assign(process.env, planted);
  let env: NodeJS.ProcessEnv | undefined;
  const spawnImpl = ((cmd: string, args: readonly string[], opts: SpawnOptions) => { env = opts.env; return spawn(cmd, args, opts); }) as typeof spawn;
  const cfg = loadConfig({ SUBHARNESS_OPENCODE_BIN: bin, SUBHARNESS_STATE_DIR: tmp() });
  // a stale file of a dead process is swept at start
  const stale = sandboxFilePath(cfg, "999999999");
  mkdirSync(join(cfg.dirs.state, "sandbox"), { recursive: true });
  writeFileSync(stale, "{}");
  const b = new OpencodeBackend(cfg, {}, spawnImpl);
  try {
    await b.start();
    assert.equal(env?.OPENCODE_SANDBOX_CONFIG_PATH, sandboxFilePath(cfg));
    for (const k of ["OPENCODE_SANDBOX_CONFIG", "OPENCODE_DISABLE_SANDBOX", "OPENCODE_SANDBOX_FOO", "opencode_disable_sandbox", "Opencode_Sandbox_Config", "opencode_sandbox_config_path"]) {
      assert.equal(env?.[k], undefined, k);
    }
    assert.deepEqual(Object.keys(env ?? {}).filter((k) => /^opencode_(disable_sandbox|sandbox)/i.test(k)), ["OPENCODE_SANDBOX_CONFIG_PATH"]);
    assert.equal(JSON.parse(readFileSync(sandboxFilePath(cfg), "utf8")).mode, "permissive"); // valid from the start
    assert.equal(existsSync(stale), false);
    assert.ok(b.sandbox);
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    await b.stop();
  }
  assert.equal(existsSync(sandboxFilePath(cfg)), false);
});

test("private mode: a broken sandbox.json override is a clear start failure", async () => {
  const cfg = loadConfig({ SUBHARNESS_OPENCODE_BIN: fakeBin(), SUBHARNESS_STATE_DIR: tmp() });
  mkdirSync(cfg.dirs.config, { recursive: true });
  writeFileSync(join(cfg.dirs.config, "sandbox.json"), "{not json");
  const b = new OpencodeBackend(cfg, {});
  try {
    await assert.rejects(b.start(), (e: unknown) => e instanceof BackendUnavailable && /sandbox\.json/.test((e as Error).message));
  } finally { await b.stop(); }
});

test("shared server untouched: url mode gets no sandbox file", async () => {
  const fake = await startFake({ password: "pw" });
  const b = urlBackend(fake);
  try {
    await b.start();
    assert.equal(b.sandbox, undefined);
  } finally { await b.stop(); fake.stop(); }
});

test("every event type mapEvent handles is in the subscription list (a missing one never arrives)", () => {
  const src = readFileSync(new URL("../src/opencode.ts", import.meta.url), "utf8");
  const body = src.slice(src.indexOf("function mapEvent("));
  const handled = [...body.matchAll(/case "(session\.[a-z.]+)"/g)].map((m) => m[1]);
  assert.ok(handled.includes("session.execution.started"), "mapEvent handles execution.started");
  for (const t of handled) assert.ok(EVENT_TYPES.includes(t), `${t} is subscribed`);
});

test("configFacts maps providers, integrations and config dirs", async () => {
  const fake = await startFake({
    password: "pw",
    info: { version: "2.4.5", pid: 7 }, // 2.4.5 answers at the top level (the fake default wraps it in data)
    configDirs: [
      { type: "document", path: "/home/u/.config/opencode/opencode.json", info: { providers: { x: { settings: { apiKey: "SENTINEL-7" } } } } },
      { type: "directory", path: "/home/u/.config/opencode" }, { type: "directory", path: "/w/.opencode" },
    ],
    providers: [{ id: "reflection", integrationID: "custom", name: "Reflection", activation: "enabled", package: "x", settings: { apiKey: "SENTINEL-1", baseURL: "https://api.example.test/v1" } }],
    integrations: [{
      id: "custom", name: "Custom", methods: [{ type: "key", label: "API key" }, { type: "env", names: ["CUSTOM_API_KEY", "CUSTOM_ALT"] }],
      connections: [{ type: "credential", id: "cred_1", label: "SENTINEL-3", method: "key" }, { type: "env", name: "CUSTOM_API_KEY" }],
    }],
  });
  const b = urlBackend(fake);
  try {
    const f = await b.configFacts();
    assert.equal(f.version, "2.4.5");
    assert.deepEqual(f.configDirs, ["/home/u/.config/opencode", "/w/.opencode"]);
    assert.deepEqual(f.configFiles, ["/home/u/.config/opencode/opencode.json"]);
    assert.ok(!JSON.stringify(f).includes("SENTINEL-7"), "a config document's contents must not be carried");
    assert.deepEqual(f.providers, [{ id: "reflection", name: "Reflection", integrationId: "custom", activation: "enabled", apiKeySet: true }]);
    assert.deepEqual(f.integrations, [{
      id: "custom", name: "Custom", envNames: ["CUSTOM_API_KEY", "CUSTOM_ALT"], offersKey: true,
      connections: [{ type: "credential", method: "key" }, { type: "env", name: "CUSTOM_API_KEY" }],
    }]);
  } finally { await b.stop(); await fake.stop(); }
});

test("configFacts survives missing /api/info and a non-array /api/config", async () => {
  const fake = await startFake({ password: "pw", info: { data: { version: "9.9.9" } }, configDirs: { oops: true } });
  const b = urlBackend(fake);
  try {
    const f = await b.configFacts();
    assert.equal(f.version, "9.9.9");
    assert.deepEqual(f.configDirs, []);
    assert.deepEqual(f.configFiles, []);
    assert.deepEqual(f.providers, []);
  } finally { await b.stop(); await fake.stop(); }
});

test("configFacts never carries a secret and never asks for credentials", async () => {
  const fake = await startFake({
    password: "pw",
    providers: [{ id: "p", name: "P", activation: "auto", settings: { apiKey: "SENTINEL-1", headers: { authorization: "SENTINEL-5" } }, headers: { "x-key": "SENTINEL-6" } }],
    credentials: [{ id: "cred_1", value: { key: "SENTINEL-2" } }],
    integrations: [{ id: "p", name: "P", methods: [{ type: "key" }], connections: [{ type: "credential", id: "cred_1", label: "SENTINEL-3", method: "key", value: { key: "SENTINEL-2" } }] }],
  });
  const b = urlBackend(fake);
  try {
    const out = JSON.stringify(await b.configFacts());
    for (const s of ["SENTINEL-1", "SENTINEL-2", "SENTINEL-3", "SENTINEL-5", "SENTINEL-6"]) assert.ok(!out.includes(s), `${s} leaked`);
    assert.ok(!fake.requests.some((r) => r.path.startsWith("/api/credential")));
  } finally { await b.stop(); await fake.stop(); }
});

test("configFacts waits for the provider list to finish filling on a cold start, once per location", async () => {
  const provider = { id: "custom", integrationID: null, name: "Custom", activation: "enabled", settings: {} };
  const fake = await startFake({ password: "pw", providers: [provider], providerLazyCalls: 2, integrations: [{ id: "custom", name: "Custom", methods: [{ type: "key" }], connections: [] }] });
  const b = urlBackend(fake);
  try {
    const f = await b.configFacts();
    assert.deepEqual(f.providers.map((p) => p.id), ["custom"]);
    assert.equal(f.providers[0].integrationId, "custom"); // a null integrationID falls back to the id
    const reads = () => fake.requests.filter((r) => r.path === "/api/provider").length;
    const before = reads();
    await b.configFacts();
    assert.equal(reads(), before + 1, "a settled location is read once per call");
  } finally { await b.stop(); await fake.stop(); }
});

test("configFacts: an error or broken answer from the provider endpoint says nothing of its body", async () => {
  const fake = await startFake({
    password: "pw",
    extraRoutes: () => false,
  });
  const b = urlBackend(fake);
  const real = (b as unknown as { api: (...a: unknown[]) => Promise<unknown> }).api.bind(b);
  (b as unknown as { api: unknown }).api = async (method: string, path: string, body?: unknown) => {
    if (path.startsWith("/api/provider")) throw new Error('opencode GET /api/provider -> HTTP 500: {"settings":{"apiKey":"SENTINEL-11"}}');
    return real(method, path, body);
  };
  try {
    await assert.rejects(b.configFacts(), (e: unknown) => e instanceof Error && !/SENTINEL-11/.test(e.message) && /unreadable answer/.test(e.message));
  } finally { await b.stop(); await fake.stop(); }
});
