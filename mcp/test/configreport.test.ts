import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import type { IntegrationInfo, ProviderInfo } from "../src/backend.ts";
import { catalogueLines, configFilePath, formatReport, parseDebugPaths, providerStatus, redactUrl } from "../src/configreport.ts";

const prov = (o: Partial<ProviderInfo> = {}): ProviderInfo => ({ id: "p", name: "P", integrationId: "p", activation: "enabled", apiKeySet: false, ...o });
const integ = (o: Partial<IntegrationInfo> = {}): IntegrationInfo => ({ id: "p", name: "P", envNames: [], offersKey: true, connections: [], ...o });

test("providerStatus: the five statuses and their precedence", () => {
  assert.equal(providerStatus(prov(), integ({ envNames: ["OPENROUTER_API_KEY"], connections: [{ type: "env", name: "OPENROUTER_API_KEY" }] })), "connected via env OPENROUTER_API_KEY");
  assert.equal(providerStatus(prov(), integ({ connections: [{ type: "credential", method: "key" }] })), "connected via saved credential");
  assert.equal(providerStatus(prov({ apiKeySet: true }), integ({ envNames: ["MYPROV_API_KEY"] })), "key set in the config file");
  assert.equal(providerStatus(prov(), integ({ envNames: ["MYPROV_API_KEY"] })), "not connected: expects MYPROV_API_KEY");
  assert.equal(providerStatus(prov(), integ()), "no key to check (may still work)");
  assert.equal(providerStatus(prov(), undefined), "no key to check (may still work)");
  // a key written as {env:NAME} says which variable it reads, and whether that variable reaches opencode when known
  const ref = prov({ apiKeySet: true, apiKeyEnv: "MY_KEY" });
  assert.match(providerStatus(ref, integ(), () => true), /^key from env MY_KEY/);
  assert.match(providerStatus(ref, integ(), () => false), /^not connected: the config file reads env MY_KEY, which is not set or not passed on/);
  assert.match(providerStatus(ref, integ()), /reads env MY_KEY; not checked/);
  // a connection beats a key in the config
  assert.equal(providerStatus(prov({ apiKeySet: true }), integ({ connections: [{ type: "credential", method: "key" }] })), "connected via saved credential");
});

const CAT: IntegrationInfo[] = [
  integ({ id: "groq", name: "Groq", envNames: ["GROQ_API_KEY"] }),
  integ({ id: "openrouter", name: "OpenRouter", envNames: ["OPENROUTER_API_KEY"] }),
  integ({ id: "local", name: "Local Thing", envNames: [], offersKey: false }),
];

test("catalogueLines: matches id and name words, shows env names and key login", () => {
  assert.deepEqual(catalogueLines(CAT, ["groq"]), ["- groq (Groq): env GROQ_API_KEY; key login"]);
  assert.deepEqual(catalogueLines(CAT, ["local", "thing"]), ["- local (Local Thing): env none"]);
  assert.deepEqual(catalogueLines(CAT, ["zzz"]), []);
  assert.equal(catalogueLines(CAT, []).length, 3);
});

test("catalogueLines: a broad word is capped at 50 with a count of the rest", () => {
  const many = Array.from({ length: 338 }, (_, n) => integ({ id: `a${n}`, name: `A${n}` }));
  const lines = catalogueLines(many, ["a"]);
  assert.equal(lines.length, 51);
  assert.equal(lines[50], "... 288 more; add words to narrow the search");
  assert.equal(catalogueLines(many, [], Infinity).length, 338);
});

test("redactUrl drops user:password@ and leaves other values alone", () => {
  assert.equal(redactUrl("http://u:p@h:1/x"), "http://h:1/x");
  assert.equal(redactUrl("http://opencode:secret@127.0.0.1:4096"), "http://127.0.0.1:4096");
  assert.equal(redactUrl("http://127.0.0.1:4096"), "http://127.0.0.1:4096");
  assert.equal(redactUrl("shared"), "shared");
  assert.equal(redactUrl("a@b.example"), "a@b.example");
  // a raw "@" inside the password: nothing of it may remain
  assert.equal(redactUrl("http://u:p@q@127.0.0.1:1"), "http://127.0.0.1:1");
  assert.equal(redactUrl("http://u:p@h:1/path?x=a@b"), "http://h:1/path?x=a@b");
});

test("configFilePath: opencode.json, or the .jsonc that exists, with a note", () => {
  const dir = join("/home", "u", ".config", "opencode");
  assert.deepEqual(configFilePath(dir, (p) => p.endsWith("opencode.json")), { path: join(dir, "opencode.json") });
  const c = configFilePath(dir, (p) => p.endsWith("opencode.jsonc"));
  assert.equal(c.path, join(dir, "opencode.jsonc"));
  assert.match(c.note ?? "", /JSONC/);
  const none = configFilePath(dir, () => false);
  assert.equal(none.path, join(dir, "opencode.json"));
  assert.match(none.note ?? "", /does not exist yet/);
});

test("parseDebugPaths reads the config line", () => {
  const text = "home         /root\ndata         /root/.local/share/opencode\nconfig       /root/.config/opencode\nstate        /root/.local/state/opencode\n";
  assert.equal(parseDebugPaths(text), "/root/.config/opencode");
  assert.equal(parseDebugPaths("nothing useful"), undefined);
});

test("formatReport: sections, auth command only for a private server, snippet names the file", () => {
  const base = {
    settings: [], binary: "opencode", version: "2.4.5", mode: "private" as const, configDir: "/c", configFile: { path: "/c/opencode.json" },
    layers: [], privateDirs: { data: "/s/data", state: "/s/state" }, filtered: [], providers: [{ id: "openrouter", name: "OpenRouter", models: 3, status: "connected via env OPENROUTER_API_KEY" }],
    others: 337, authLogin: "SUBHARNESS_STATE_DIR='/s' npx -y subharness-mcp auth login", authImport: "SUBHARNESS_STATE_DIR='/s' npx -y subharness-mcp auth import <name>",
  };
  const r = formatReport(base);
  for (const h of ["Settings in effect", "Where things are", "Providers in play", "How to add a provider or a key"]) assert.match(r, new RegExp(h));
  assert.match(r, /file to edit to add or change a provider: \/c\/opencode\.json/);
  assert.match(r, /- openrouter \(OpenRouter\): 3 models; connected via env OPENROUTER_API_KEY/);
  assert.match(r, /337 other known providers/);
  assert.match(r, /auth login/);
  assert.match(r, /instead: SUBHARNESS_STATE_DIR='\/s' npx -y subharness-mcp auth import <name>/);
  assert.ok(!r.includes("Environment\n"));
  const shared = formatReport({ ...base, mode: "shared", authLogin: undefined, authImport: undefined, privateDirs: undefined });
  assert.ok(!shared.includes("subharness-mcp auth"));
  assert.match(shared, /opencode auth login/);
  assert.match(formatReport({ ...base, filtered: ["CORP_KEY"] }), /Environment\n- set here but not passed to opencode.*: CORP_KEY\./);
  assert.match(formatReport({ ...base, unavailable: "opencode was not found" }), /not available: opencode was not found/);
});
