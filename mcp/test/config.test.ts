import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig, subharnessDirs } from "../src/config.ts";

test("defaults with empty env", () => {
  const c = loadConfig({}, "linux", "/home/u");
  assert.deepEqual(c.server, { kind: "private" });
  assert.equal(c.opencodeBin, "opencode");
  assert.equal(c.defaultModel, undefined);
  assert.equal(c.readModel, undefined);
  assert.equal(c.foregroundSeconds, 45);
  assert.equal(c.idleTimeoutSeconds, 900);
  assert.equal(c.hardTimeoutSeconds, 0);
  assert.equal(c.loopCompactions, 2);
  assert.equal(c.stallSteps, 40);
  assert.equal(c.readSteps, 30);
  assert.equal(c.maxNudges, 4);
  assert.equal(c.maxTasks, 4);
  assert.equal(c.lowPriority, true);
  assert.equal(c.maxOutputChars, 40000);
  assert.deepEqual(c.preferredProviders, []);
  assert.equal(c.stateDir, "/home/u/.local/state/subharness");
  assert.equal(c.httpTimeoutMs, 60000);
  assert.equal(c.allowBroadDir, false);
});

test("HTTP timeout and broad-directory opt-in", () => {
  assert.equal(loadConfig({ SUBHARNESS_HTTP_TIMEOUT_MS: "2500" }).httpTimeoutMs, 2500);
  assert.throws(() => loadConfig({ SUBHARNESS_HTTP_TIMEOUT_MS: "soon" }), /SUBHARNESS_HTTP_TIMEOUT_MS/);
  assert.throws(() => loadConfig({ SUBHARNESS_HTTP_TIMEOUT_MS: "0" }), /SUBHARNESS_HTTP_TIMEOUT_MS/);
  assert.equal(loadConfig({ SUBHARNESS_ALLOW_BROAD_DIR: "true" }).allowBroadDir, true);
  assert.equal(loadConfig({ SUBHARNESS_ALLOW_BROAD_DIR: "0" }).allowBroadDir, false);
  assert.throws(() => loadConfig({ SUBHARNESS_ALLOW_BROAD_DIR: "sure" }), /SUBHARNESS_ALLOW_BROAD_DIR/);
});

test("server modes", () => {
  assert.deepEqual(loadConfig({ SUBHARNESS_SERVER: "shared" }).server, { kind: "shared" });
  assert.deepEqual(loadConfig({ SUBHARNESS_SERVER: "http://h:4096" }).server, { kind: "url", url: "http://h:4096" });
  assert.throws(() => loadConfig({ SUBHARNESS_SERVER: "bogus" }), /SUBHARNESS_SERVER/);
});

test("integers and booleans validated", () => {
  assert.throws(() => loadConfig({ SUBHARNESS_FOREGROUND_SECONDS: "abc" }), /SUBHARNESS_FOREGROUND_SECONDS/);
  assert.throws(() => loadConfig({ SUBHARNESS_MAX_TASKS: "-1" }), /SUBHARNESS_MAX_TASKS/);
  assert.throws(() => loadConfig({ SUBHARNESS_MAX_TASKS: "1.5" }), /SUBHARNESS_MAX_TASKS/);
  assert.equal(loadConfig({ SUBHARNESS_MAX_TASKS: "7" }).maxTasks, 7);
  assert.equal(loadConfig({ SUBHARNESS_LOW_PRIORITY: "FALSE" }).lowPriority, false);
  assert.equal(loadConfig({ SUBHARNESS_LOW_PRIORITY: "0" }).lowPriority, false);
  assert.throws(() => loadConfig({ SUBHARNESS_LOW_PRIORITY: "maybe" }), /SUBHARNESS_LOW_PRIORITY/);
  assert.equal(loadConfig({ SUBHARNESS_EDITOR_SHELL: "true" }).legacyEditorShell, true);
});

test("models, bin and providers", () => {
  const c = loadConfig({
    SUBHARNESS_MODEL: "a/b",
    SUBHARNESS_READ_MODEL: "c/d",
    SUBHARNESS_OPENCODE_BIN: "/x/oc",
    SUBHARNESS_PREFERRED_PROVIDERS: " one, ,two ,",
  });
  assert.equal(c.defaultModel, "a/b");
  assert.equal(c.readModel, "c/d");
  assert.equal(c.opencodeBin, "/x/oc");
  assert.deepEqual(c.preferredProviders, ["one", "two"]);
});

test("stateDir resolution", () => {
  assert.equal(loadConfig({ SUBHARNESS_STATE_DIR: "/data" }, "linux", "/h").stateDir, "/data");
  assert.equal(loadConfig({ SUBHARNESS_STATE_DIR: "${CLAUDE_PLUGIN_DATA}" }, "linux", "/h").stateDir, "/h/.local/state/subharness");
  assert.equal(loadConfig({ SUBHARNESS_STATE_DIR: "${CLAUDE_PLUGIN_DATA}", XDG_STATE_HOME: "/xdg" }, "linux", "/h").stateDir, "/xdg/subharness");
  assert.equal(loadConfig({ LOCALAPPDATA: "C:\\L" }, "win32", "C:\\u").stateDir, "C:\\L\\subharness");
});

test("SUBHARNESS_PASS_ENV: names and prefix globs", () => {
  assert.deepEqual(loadConfig({}).passEnv, []);
  assert.deepEqual(loadConfig({ SUBHARNESS_PASS_ENV: " FOO_TOKEN, MY_* ,," }).passEnv, ["FOO_TOKEN", "MY_*"]);
  assert.throws(() => loadConfig({ SUBHARNESS_PASS_ENV: "*" }), /SUBHARNESS_PASS_ENV/);
  assert.throws(() => loadConfig({ SUBHARNESS_PASS_ENV: "A*B" }), /SUBHARNESS_PASS_ENV/);
  assert.throws(() => loadConfig({ SUBHARNESS_PASS_ENV: "BAD-NAME" }), /SUBHARNESS_PASS_ENV/);
});

test("SUBHARNESS_CLIENT_TYPE: kept as given, unset by default", () => {
  assert.equal(loadConfig({}).clientType, undefined);
  assert.equal(loadConfig({ SUBHARNESS_CLIENT_TYPE: " Gemini " }).clientType, "Gemini");
});

test("subharnessDirs: well-known locations", () => {
  assert.deepEqual(subharnessDirs({}, "linux", "/h"), {
    state: "/h/.local/state/subharness",
    config: "/h/.config/subharness",
    server: { XDG_DATA_HOME: "/h/.local/share/subharness", XDG_STATE_HOME: "/h/.local/state/subharness", XDG_CACHE_HOME: "/h/.cache/subharness" },
  });
  assert.deepEqual(subharnessDirs({ XDG_CONFIG_HOME: "/c", XDG_DATA_HOME: "/d", XDG_STATE_HOME: "/s", XDG_CACHE_HOME: "/k" }, "linux", "/h"), {
    state: "/s/subharness", config: "/c/subharness",
    server: { XDG_DATA_HOME: "/d/subharness", XDG_STATE_HOME: "/s/subharness", XDG_CACHE_HOME: "/k/subharness" },
  });
  assert.deepEqual(subharnessDirs({ SUBHARNESS_STATE_DIR: "/x" }, "linux", "/h"), {
    state: "/x", config: "/x/config",
    server: { XDG_DATA_HOME: "/x/opencode/data", XDG_STATE_HOME: "/x/opencode/state", XDG_CACHE_HOME: "/x/opencode/cache" },
  });
  assert.deepEqual(subharnessDirs({ SUBHARNESS_STATE_DIR: "${CLAUDE_PLUGIN_DATA}" }, "linux", "/h"), subharnessDirs({}, "linux", "/h"));
  const w = subharnessDirs({ LOCALAPPDATA: "C:\\L", APPDATA: "C:\\R" }, "win32", "C:\\u");
  assert.equal(w.state, "C:\\L\\subharness");
  assert.equal(w.config, "C:\\R\\subharness");
  assert.deepEqual(w.server, { XDG_DATA_HOME: "C:\\L\\subharness\\opencode\\data", XDG_STATE_HOME: "C:\\L\\subharness\\opencode\\state", XDG_CACHE_HOME: "C:\\L\\subharness\\opencode\\cache" });
  assert.deepEqual(loadConfig({}, "linux", "/h").dirs, subharnessDirs({}, "linux", "/h"));
});

test("legacyDir: from SUBHARNESS_LEGACY_DIR unless unexpanded", () => {
  assert.equal(loadConfig({ SUBHARNESS_LEGACY_DIR: "/p" }, "linux", "/h").legacyDir, "/p");
  assert.equal(loadConfig({ SUBHARNESS_LEGACY_DIR: "${CLAUDE_PLUGIN_DATA}" }, "linux", "/h").legacyDir, undefined);
});

test("shell modes default", () => {
  assert.deepEqual(loadConfig({}).shellModes, ["none", "sandbox", "allowlist"]);
  assert.deepEqual(loadConfig({}).shellAllow, []);
});

test("shell modes parse", () => {
  assert.deepEqual(loadConfig({ SUBHARNESS_SHELL_MODES: "none, unsandboxed" }).shellModes, ["none", "unsandboxed"]);
});

test("unknown shell mode throws", () => {
  for (const v of [",", " , ,", ",,"]) {
    assert.throws(() => loadConfig({ SUBHARNESS_SHELL_MODES: v }), (e: Error) => /SUBHARNESS_SHELL_MODES lists no mode/.test(e.message), `"${v}"`);
  }
  // a blank value is unset, like every other setting
  assert.deepEqual(loadConfig({ SUBHARNESS_SHELL_MODES: "  " }).shellModes, ["none", "sandbox", "allowlist"]);
  assert.throws(() => loadConfig({ SUBHARNESS_SHELL_MODES: "none,bogus" }), (e: Error) =>
    e.message.includes("SUBHARNESS_SHELL_MODES") && e.message.includes("bogus"));
});

test("shell allow splits and trims", () => {
  assert.deepEqual(loadConfig({ SUBHARNESS_SHELL_ALLOW: "npm test, git commit *" }).shellAllow, ["npm test", "git commit *"]);
});

test("legacy editor shell flagged", () => {
  assert.equal(loadConfig({}).legacyEditorShell, false);
  assert.equal(loadConfig({ SUBHARNESS_EDITOR_SHELL: "false" }).legacyEditorShell, true);
});
