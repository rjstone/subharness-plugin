import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.ts";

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
  assert.equal(c.editorShell, false);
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
  assert.equal(loadConfig({ SUBHARNESS_EDITOR_SHELL: "true" }).editorShell, true);
  assert.equal(loadConfig({ SUBHARNESS_EDITOR_SHELL: "1" }).editorShell, true);
  assert.equal(loadConfig({ SUBHARNESS_EDITOR_SHELL: "0" }).editorShell, false);
  assert.throws(() => loadConfig({ SUBHARNESS_EDITOR_SHELL: "yes" }), /SUBHARNESS_EDITOR_SHELL/);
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
