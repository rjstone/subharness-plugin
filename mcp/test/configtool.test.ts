import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.ts";
import { loadConfig } from "../src/config.ts";
import { BackendUnavailable } from "../src/opencode.ts";
import { FakeBackend } from "./fake-backend.ts";

async function setup(env: Record<string, string> = {}, backend = new FakeBackend()) {
  const root = mkdtempSync(join(tmpdir(), "subharness-config-"));
  const stateDir = join(root, "state");
  const full = { SUBHARNESS_STATE_DIR: stateDir, PATH: process.env.PATH ?? "", ...env };
  const server = createServer({ cfg: loadConfig(full), backend, processCwd: root, env: full });
  const client = new Client({ name: "test", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { content: { type: string; text: string }[]; isError?: boolean };
    return { text: r.content.map((c) => c.text).join("\n"), isError: r.isError === true };
  };
  return { stateDir, backend, call, close: async () => { await client.close(); await server.close(); rmSync(root, { recursive: true, force: true }); } };
}

test("config by default: providers in play with status, a count of the rest, no catalogue", async () => {
  const t = await setup();
  try {
    const r = await t.call("config");
    assert.equal(r.isError, false, r.text);
    assert.match(r.text, /Settings in effect\n- SUBHARNESS_STATE_DIR=/);
    assert.match(r.text, /opencode: opencode \(version 2\.4\.5\)/);
    assert.match(r.text, /- openrouter \(OpenRouter\): 0 models; connected via env OPENROUTER_API_KEY/);
    assert.match(r.text, /1 other known providers; ask with the provider argument/);
    assert.ok(!r.text.includes("- groq (Groq)"), "the catalogue must not be dumped by default");
  } finally { await t.close(); }
});

test("config provider: and all: list catalogue entries", async () => {
  const t = await setup();
  try {
    let r = await t.call("config", { provider: "groq" });
    assert.match(r.text, /Providers matching "groq"\n- groq \(Groq\): env GROQ_API_KEY; key login/);
    r = await t.call("config", { provider: "zzz nothing" });
    assert.match(r.text, /No provider matches "zzz nothing"\./);
    r = await t.call("config", { all: true });
    assert.match(r.text, /All 2 known providers\n- openrouter[^\n]*\n- groq/);
  } finally { await t.close(); }
});

test("config private mode: file to edit, private folders and the auth command with the state folder", async () => {
  const t = await setup();
  try {
    const { text } = await t.call("config");
    assert.match(text, /file to edit to add or change a provider: .*opencode\.json \(does not exist yet; create it\)/);
    assert.ok(text.includes(join(t.stateDir, "opencode", "data")), "private data folder");
    assert.ok(text.includes(join(t.stateDir, "config", "opencode.json")), "subharness's own config file");
    assert.match(text, /laid over/);
    assert.match(text, /server: private/);
    assert.ok(text.includes(`SUBHARNESS_STATE_DIR='${t.stateDir}' `) && /auth login/.test(text), "auth command always names the state folder");
    assert.match(text, /auth import <name>/);
    assert.match(text, /"providers": \{/);
    assert.match(text, /placeholder/);
  } finally { await t.close(); }
});

test("config shared and URL modes print no subharness auth command; a URL's password is redacted", async () => {
  for (const server of ["shared", "http://opencode:SENTINEL-PW@127.0.0.1:1"]) {
    const t = await setup({ SUBHARNESS_SERVER: server });
    try {
      const { text, isError } = await t.call("config");
      assert.equal(isError, false);
      assert.ok(!text.includes("subharness-mcp auth"), server);
      assert.match(text, /opencode auth login/);
      assert.ok(!text.includes("SENTINEL-PW"), "password leaked");
      if (server !== "shared") assert.match(text, /SUBHARNESS_SERVER=http:\/\/127\.0\.0\.1:1\b/);
    } finally { await t.close(); }
  }
});

test("config names a filtered variable some provider expects, never its value, and never excluded or unrelated names", async () => {
  const backend = new FakeBackend();
  backend.facts = { ...backend.facts, integrations: [...backend.facts.integrations, { id: "corp", name: "Corp", envNames: ["CORP_KEY", "CLAUDE_CODE_TOKEN"], offersKey: true, connections: [] }] };
  const t = await setup({ CORP_KEY: "SENTINEL-4", GITHUB_TOKEN: "SENTINEL-5", CLAUDE_CODE_TOKEN: "SENTINEL-6", SUBHARNESS_X_API_KEY: "SENTINEL-7" }, backend);
  try {
    const { text } = await t.call("config", { all: true });
    assert.match(text, /Environment\n- set here but not passed to opencode, although a provider expects it: CORP_KEY\. .*SUBHARNESS_PASS_ENV/);
    assert.ok(!/SENTINEL-[4567]/.test(text), "a value leaked");
    assert.match(text, /- SUBHARNESS_X_API_KEY \(not a subharness setting; value not shown\)/);
    assert.ok(!text.includes("GITHUB_TOKEN"));
    assert.ok(!/passed to opencode[^\n]*CLAUDE_CODE_TOKEN/.test(text));
  } finally { await t.close(); }
});

test("config still reports settings and paths when opencode is unavailable, and is not an error", async () => {
  const backend = new FakeBackend();
  backend.startError = new BackendUnavailable("opencode was not found: set SUBHARNESS_OPENCODE_BIN to the path of the opencode binary (now \"/no/such\")");
  const t = await setup({ SUBHARNESS_OPENCODE_BIN: "/no/such" }, backend);
  try {
    const { text, isError } = await t.call("config");
    assert.equal(isError, false);
    assert.match(text, /Settings in effect\n- SUBHARNESS_OPENCODE_BIN=\/no\/such/);
    assert.match(text, /file to edit to add or change a provider: .*opencode\.json/);
    assert.match(text, /\(a guess: opencode did not report it\)/);
    assert.match(text, /opencode's own view is not available: opencode was not found/);
    assert.match(text, /How to add a provider or a key/);
  } finally { await t.close(); }
});

test("config: unknown arguments are an error, and models is unchanged", async () => {
  const t = await setup();
  try {
    const bad = await t.call("config", { reload: true });
    assert.equal(bad.isError, true);
    assert.match(bad.text, /reload/);
    const m = await t.call("models");
    assert.equal(m.text, "- anthropic/claude-opus-5-5 (Claude Opus 5.5) variants: high\n- opencode/kimi-k3-free (Kimi K3) free");
  } finally { await t.close(); }
});

test("config: a raw @ in the server password is fully redacted; OPENCODE_CONFIG shows no value and only in private mode", async () => {
  let t = await setup({ SUBHARNESS_SERVER: "http://u:SENTINEL-8@SENTINEL-9@127.0.0.1:1" });
  try {
    const { text } = await t.call("config");
    assert.ok(!/SENTINEL-[89]/.test(text), text);
    assert.match(text, /SUBHARNESS_SERVER=http:\/\/127\.0\.0\.1:1\n/);
  } finally { await t.close(); }
  t = await setup({ OPENCODE_CONFIG: "/home/someone/private/oc.json" });
  try {
    const { text } = await t.call("config");
    assert.match(text, /OPENCODE_CONFIG is set in the environment/);
    assert.ok(!text.includes("someone"), "a path leaked");
  } finally { await t.close(); }
  t = await setup({ OPENCODE_CONFIG: "/home/someone/private/oc.json", SUBHARNESS_SERVER: "shared" });
  try {
    assert.ok(!/OPENCODE_CONFIG is set/.test((await t.call("config")).text));
  } finally { await t.close(); }
});

test("config notes keys and tasks left in the old plugin data folder, with a copy command, never their contents", async () => {
  const legacy = mkdtempSync(join(tmpdir(), "subharness-legacy-"));
  mkdirSync(join(legacy, "opencode", "data", "opencode"), { recursive: true });
  writeFileSync(join(legacy, "opencode", "data", "opencode", "auth.json"), '{"x":{"key":"SECRET-VALUE"}}');
  writeFileSync(join(legacy, "tasks.json"), "{}");
  const t = await setup({ SUBHARNESS_LEGACY_DIR: legacy });
  try {
    const { text } = await t.call("config");
    assert.ok(text.includes(`mkdir -p '${join(t.stateDir, "opencode", "data", "opencode")}' && cp '${join(legacy, "opencode", "data", "opencode", "auth.json")}' '${join(t.stateDir, "opencode", "data", "opencode", "auth.json")}'`), text);
    assert.match(text, /tasks\.json/);
    assert.ok(!text.includes("SECRET-VALUE"));
  } finally { await t.close(); }
  const t2 = await setup({ SUBHARNESS_LEGACY_DIR: mkdtempSync(join(tmpdir(), "subharness-empty-")) });
  try { assert.doesNotMatch((await t2.call("config")).text, /old folder/); } finally { await t2.close(); }
});

test("config reports the sandbox as not loaded when the plugin failed to load, and active otherwise", async () => {
  for (const [load, want] of [
    [{ state: "failed", why: "opencode could not load the opencode-sandbox plugin (Plugin failed to load)" }, /sandbox: not loaded: opencode could not load the opencode-sandbox plugin/],
    [{ state: "pending" }, /sandbox: active/],
    [{ state: "loaded" }, /sandbox: active/],
  ] as const) {
    const backend = new FakeBackend();
    backend.pluginLoad = load;
    const root = mkdtempSync(join(tmpdir(), "subharness-config-"));
    const full = { SUBHARNESS_STATE_DIR: join(root, "state"), PATH: process.env.PATH ?? "" };
    const server = createServer({ cfg: loadConfig(full), backend, processCwd: root, env: full, sandboxStatus: () => ({ state: "active" }) });
    const client = new Client({ name: "test", version: "0.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    try {
      const r = (await client.callTool({ name: "config", arguments: {} })) as { content: { text: string }[] };
      assert.match(r.content.map((c) => c.text).join("\n"), want);
    } finally { await client.close(); await server.close(); rmSync(root, { recursive: true, force: true }); }
  }
});
