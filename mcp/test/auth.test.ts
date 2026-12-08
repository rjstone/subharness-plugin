import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { authHint, planAuth } from "../src/authcmd.ts";
import { loadConfig } from "../src/config.ts";

const SERVER = fileURLToPath(new URL("../src/server.ts", import.meta.url));
const tmp = () => mkdtempSync(join(tmpdir(), "sh-auth-"));

test("planAuth: login, logout and list run opencode's command against the private folders", () => {
  const state = tmp();
  const env = { SUBHARNESS_STATE_DIR: state };
  const dirs = loadConfig(env).dirs.server;
  assert.deepEqual(planAuth(["login"], env), { kind: "run", args: ["auth", "login", "--standalone"], dirs });
  assert.deepEqual(planAuth(["login", "openrouter"], env), { kind: "run", args: ["auth", "login", "--standalone", "openrouter"], dirs });
  assert.deepEqual(planAuth(["logout", "x"], env), { kind: "run", args: ["auth", "logout", "--standalone", "x"], dirs });
  assert.deepEqual(planAuth(["list"], env), { kind: "run", args: ["auth", "list", "--standalone"], dirs });
});

test("planAuth: the default state folder is used when none is set", () => {
  const p = planAuth(["list"], {});
  assert.equal(p.kind, "run");
  if (p.kind === "run") assert.deepEqual(p.dirs, loadConfig({}).dirs.server);
});

test("planAuth: import needs names or --all; export, unknown words and nothing refuse", () => {
  const env = { SUBHARNESS_STATE_DIR: tmp() };
  const p = planAuth(["import", "a", "b"], env);
  assert.ok(p.kind === "import" && JSON.stringify(p.names) === '["a","b"]');
  const all = planAuth(["import", "--all"], env);
  assert.ok(all.kind === "import" && all.names === "all");
  for (const argv of [["import"], ["import", "--all", "x"], ["import", "--bogus"], ["export"], ["frobnicate"], []]) {
    const r = planAuth(argv, env);
    assert.equal(r.kind, "refuse", JSON.stringify(argv));
    if (r.kind === "refuse") assert.match(r.message, /usage: subharness-mcp auth/);
  }
  const imp = planAuth(["import"], env);
  assert.ok(imp.kind === "refuse" && /--all/.test(imp.message));
});

test("planAuth: shared and URL servers refuse and point at opencode auth login", () => {
  for (const s of ["shared", "http://127.0.0.1:1234"]) {
    for (const argv of [["login"], ["list"], ["import", "--all"]]) {
      const r = planAuth(argv, { SUBHARNESS_SERVER: s });
      assert.ok(r.kind === "refuse" && /opencode auth login/.test(r.message), `${s} ${argv}`);
    }
  }
});

/** A fake `opencode`: logs argv and XDG_DATA_HOME as JSON lines, prints a sentinel on export, saves import's stdin. */
function fakeOpencode(): { bin: string; log: string; stdin: string } {
  const dir = tmp();
  const script = join(dir, "fake.mjs");
  const log = join(dir, "log.jsonl");
  const stdin = join(dir, "stdin.txt");
  writeFileSync(script, `
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const a = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: a, data: process.env.XDG_DATA_HOME ?? null }) + "\\n");
if (a.includes("export")) {
  if (process.env.FAKE_EXPORT_EXIT) { console.error("export failed"); process.exit(Number(process.env.FAKE_EXPORT_EXIT)); }
  process.stdout.write(JSON.stringify({ key: "SENTINEL-AUTH" }));
} else if (a.includes("import")) {
  const input = readFileSync(0, "utf8");
  writeFileSync(${JSON.stringify(stdin)}, input);
  if (!input.trim()) { console.error("Expected a valid JSON string"); process.exit(1); }
  if (process.env.FAKE_ECHO) console.error("echo: " + input);
  console.error("Imported " + (process.env.FAKE_IMPORT_COUNT ?? "1") + " credentials" + (process.env.FAKE_SKIPPED ? ", skipped " + process.env.FAKE_SKIPPED + " already present" : ""));
  process.exit(Number(process.env.FAKE_IMPORT_EXIT ?? 0));
} else { console.log("fake ok"); process.exit(Number(process.env.FAKE_RUN_EXIT ?? 0)); }
`);
  const bin = join(dir, "opencode");
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  chmodSync(bin, 0o755);
  return { bin, log, stdin };
}

const run = (argv: string[], env: Record<string, string>) =>
  spawnSync(process.execPath, [SERVER, "auth", ...argv], { env: { PATH: process.env.PATH ?? "", ...env }, encoding: "utf8" });
const calls = (log: string) => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);

test("auth list runs opencode with the private data folder", () => {
  const f = fakeOpencode();
  const state = tmp();
  const r = run(["list"], { SUBHARNESS_OPENCODE_BIN: f.bin, SUBHARNESS_STATE_DIR: state });
  assert.equal(r.status, 0);
  assert.deepEqual(calls(f.log), [{ argv: ["auth", "list", "--standalone"], data: join(state, "opencode", "data") }]);
});

test("auth import pipes export to import without the secret passing through our output", () => {
  const f = fakeOpencode();
  const state = tmp();
  const r = run(["import", "openrouter", "groq"], { SUBHARNESS_OPENCODE_BIN: f.bin, SUBHARNESS_STATE_DIR: state, XDG_DATA_HOME: "/their/data" });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!(r.stdout + r.stderr).includes("SENTINEL-AUTH"), "the secret reached our output");
  assert.match(readFileSync(f.stdin, "utf8"), /SENTINEL-AUTH/); // it did arrive at import
  const c = calls(f.log);
  const exports = c.filter((x) => x.argv.includes("export"));
  const imports = c.filter((x) => x.argv.includes("import"));
  assert.deepEqual(exports.map((x) => x.argv), [["auth", "export", "--standalone", "openrouter"], ["auth", "export", "--standalone", "groq"]]);
  assert.ok(exports.every((x) => x.data === "/their/data"), "export must read the caller's own store");
  assert.equal(imports.length, 2);
  assert.ok(imports.every((x) => x.data === join(state, "opencode", "data")), "import must write the private store");
  assert.match(r.stderr, /Copied openrouter, groq/);
});

test("auth import --all exports without a target", () => {
  const f = fakeOpencode();
  const r = run(["import", "--all"], { SUBHARNESS_OPENCODE_BIN: f.bin, SUBHARNESS_STATE_DIR: tmp() });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(calls(f.log).find((x) => x.argv.includes("export"))?.argv, ["auth", "export", "--standalone"]);
});

test("auth import: a failed export or import is a nonzero exit and no success line", () => {
  for (const [k, code] of [["FAKE_EXPORT_EXIT", "3"], ["FAKE_IMPORT_EXIT", "4"]] as const) {
    const f = fakeOpencode();
    const r = run(["import", "openrouter"], { SUBHARNESS_OPENCODE_BIN: f.bin, SUBHARNESS_STATE_DIR: tmp(), [k]: code });
    assert.equal(r.status, Number(code), `${k}: ${r.stderr}`);
    assert.ok(!/Copied/.test(r.stderr));
    assert.match(r.stderr, new RegExp(k === "FAKE_EXPORT_EXIT" ? "export failed" : "import failed"));
  }
});

test("auth import: opencode saying it imported 0 credentials is a failure, not a success", () => {
  const f = fakeOpencode();
  const r = run(["import", "openrouter"], { SUBHARNESS_OPENCODE_BIN: f.bin, SUBHARNESS_STATE_DIR: tmp(), FAKE_IMPORT_COUNT: "0" });
  assert.equal(r.status, 1);
  assert.ok(!/Copied/.test(r.stderr));
  assert.match(r.stderr, /no saved credential for "openrouter"/);
});

test("auth import: credentials already present are not an error", () => {
  const f = fakeOpencode();
  const r = run(["import", "openrouter"], { SUBHARNESS_OPENCODE_BIN: f.bin, SUBHARNESS_STATE_DIR: tmp(), FAKE_IMPORT_COUNT: "0", FAKE_SKIPPED: "1" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /already present/);
});

test("auth import: no count line from opencode means it cannot be confirmed (nonzero), not success", () => {
  const f = fakeOpencode();
  const r = run(["import", "openrouter"], { SUBHARNESS_OPENCODE_BIN: f.bin, SUBHARNESS_STATE_DIR: tmp(), FAKE_IMPORT_COUNT: "x" });
  assert.equal(r.status, 1);
  assert.ok(!/Copied/.test(r.stderr));
  assert.match(r.stderr, /could not confirm/);
});

test("auth import: only the count line of import's output is relayed, never an echo of its input", () => {
  const f = fakeOpencode();
  const r = run(["import", "openrouter"], { SUBHARNESS_OPENCODE_BIN: f.bin, SUBHARNESS_STATE_DIR: tmp(), FAKE_ECHO: "1" });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!(r.stdout + r.stderr).includes("SENTINEL-AUTH"));
  assert.ok(!r.stderr.includes("echo:"));
});

test("auth import: a failure partway names what was already copied", () => {
  const f = fakeOpencode();
  // the fake's export fails for the second name only
  writeFileSync(f.bin, readFileSync(f.bin, "utf8").replace('exec "', 'if [ "$4" = "second" ] && [ "$2" = "export" ]; then echo bad >&2; exit 5; fi\nexec "'));
  const r = run(["import", "first", "second"], { SUBHARNESS_OPENCODE_BIN: f.bin, SUBHARNESS_STATE_DIR: tmp() });
  assert.equal(r.status, 5, r.stderr);
  assert.match(r.stderr, /could not copy second: opencode's export failed/);
  assert.match(r.stderr, /Already copied before this: first\./);
});

test("auth: export, unknown subcommands and a missing binary exit nonzero", () => {
  const env = { SUBHARNESS_STATE_DIR: tmp() };
  let r = run(["export"], env);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage: subharness-mcp auth/);
  r = run(["frobnicate"], env);
  assert.equal(r.status, 2);
  r = run(["list"], { ...env, SUBHARNESS_OPENCODE_BIN: "/no/such/opencode" });
  assert.equal(r.status, 127);
  assert.match(r.stderr, /set SUBHARNESS_OPENCODE_BIN/);
  r = run(["list"], { ...env, SUBHARNESS_SERVER: "shared" });
  assert.equal(r.status, 2);
});

test("authHint: sets the state folder only when SUBHARNESS_STATE_DIR was set; npx when installed from npm, node <path> otherwise", () => {
  const cfg = loadConfig({ SUBHARNESS_STATE_DIR: "/data/sh" });
  assert.equal(authHint({ cfg, argv1: "/home/u/.npm/_npx/abc/node_modules/subharness-mcp/dist/server.js", platform: "linux" }), "SUBHARNESS_STATE_DIR='/data/sh' npx -y subharness-mcp auth login");
  assert.equal(authHint({ cfg, argv1: "/usr/lib/node_modules/subharness-mcp/dist/server.js", platform: "linux" }), "SUBHARNESS_STATE_DIR='/data/sh' npx -y subharness-mcp auth login");
  assert.equal(authHint({ cfg, argv1: "/p/mcp/dist/server.js", platform: "linux" }), "SUBHARNESS_STATE_DIR='/data/sh' node /p/mcp/dist/server.js auth login");
  assert.equal(authHint({ cfg, argv1: "/my plugin/server.js", platform: "linux" }), "SUBHARNESS_STATE_DIR='/data/sh' node '/my plugin/server.js' auth login");
  assert.equal(authHint({ cfg, argv1: "/p/server.js", platform: "linux", sub: "import <name>" }), "SUBHARNESS_STATE_DIR='/data/sh' node /p/server.js auth import <name>");
  // the default folders are the same for the terminal and every harness: no prefix
  assert.equal(authHint({ cfg: loadConfig({}), argv1: "/p/server.js", platform: "linux" }), "node /p/server.js auth login");
  assert.equal(authHint({ cfg: loadConfig({}), argv1: "C:\\p\\server.js", platform: "win32" }), "node C:\\p\\server.js auth login");
});

test("authHint: a custom opencode binary is carried, quotes in values are escaped", () => {
  const cfg = loadConfig({ SUBHARNESS_STATE_DIR: "/it's/dir", SUBHARNESS_OPENCODE_BIN: "/opt/oc/bin/opencode" });
  assert.equal(authHint({ cfg, argv1: "/p/server.js", platform: "linux" }),
    "SUBHARNESS_STATE_DIR='/it'\\''s/dir' SUBHARNESS_OPENCODE_BIN='/opt/oc/bin/opencode' node /p/server.js auth login");
});

test("authHint: Windows gets a cmd.exe and a PowerShell form", () => {
  const cfg = loadConfig({ SUBHARNESS_STATE_DIR: "C:\\d" }, "win32");
  const h = authHint({ cfg, argv1: "C:\\p q\\server.js", platform: "win32" });
  assert.ok(h.includes('set "SUBHARNESS_STATE_DIR=C:\\d" && node "C:\\p q\\server.js" auth login   (cmd.exe)'), h);
  assert.ok(h.includes("$env:SUBHARNESS_STATE_DIR='C:\\d'; node \"C:\\p q\\server.js\" auth login   (PowerShell)"), h);
});
