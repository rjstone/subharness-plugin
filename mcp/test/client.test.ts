import { test } from "node:test";
import assert from "node:assert/strict";
import { shapeFromArgs, shapeFromClientInfo, shapeFromEnv, shapeFromName } from "../src/client.ts";

test("shapeFromName: shape ids and harness aliases, any case", () => {
  for (const id of ["generic", "gemini", "codex", "copilot", "cursor", "augment", "devin", "antigravity", "cline", "grok"]) {
    assert.equal(shapeFromName(id), id);
  }
  const aliases: Record<string, string> = {
    claude: "generic", "claude-code": "generic", vscode: "copilot", "vs-code": "copilot", auggie: "augment",
    agy: "antigravity", kiro: "generic", amp: "generic",
  };
  for (const [name, id] of Object.entries(aliases)) assert.equal(shapeFromName(name), id, name);
  assert.equal(shapeFromName("Gemini"), "gemini");
  assert.equal(shapeFromName("VSCODE"), "copilot");
  assert.equal(shapeFromName("nonsense"), undefined);
  assert.equal(shapeFromName(""), undefined);
});

test("shapeFromArgs: --client-type X and --client-type=X", () => {
  assert.equal(shapeFromArgs(["--client-type", "gemini"]), "gemini");
  assert.equal(shapeFromArgs(["x", "--client-type=Codex", "y"]), "Codex");
  assert.equal(shapeFromArgs(["--client-type"]), ""); // present without a value
  assert.equal(shapeFromArgs(["--client-type", "--foo"]), "");
  assert.equal(shapeFromArgs([]), undefined);
  assert.equal(shapeFromArgs(["--other", "gemini"]), undefined);
});

test("shapeFromEnv: only the plugin-scoped COPILOT_PLUGIN_ROOT decides", () => {
  assert.equal(shapeFromEnv({}), undefined);
  assert.equal(shapeFromEnv({ COPILOT_PLUGIN_ROOT: "/x" }), "copilot");
  assert.equal(shapeFromEnv({ COPILOT_PLUGIN_ROOT: "/x", CLAUDECODE: "1" }), "copilot");
  // Inherited by every shell a harness starts, so a different harness run from there would carry them.
  assert.equal(shapeFromEnv({ CLAUDECODE: "1" }), undefined);
  assert.equal(shapeFromEnv({ GEMINI_CLI: "1" }), undefined);
  assert.equal(shapeFromEnv({ CLINE_CONNECTOR_CLI_LAUNCH: "1" }), undefined);
});

test("shapeFromClientInfo: exact client names only", () => {
  const names: Record<string, string> = {
    "claude-code": "generic", "gemini-cli-mcp-client": "gemini", "codex-mcp-client": "codex",
    "hermes-mcp-client": "augment", "@cline/core": "cline", "Visual Studio Code": "copilot",
    "Visual Studio Code - Insiders": "copilot", "Code - OSS": "copilot", "copilot-cli": "copilot",
    "cursor-vscode": "cursor", "Cursor": "cursor",
  };
  for (const [name, id] of Object.entries(names)) assert.equal(shapeFromClientInfo(name), id, name);
  assert.equal(shapeFromClientInfo("mcp-test-client"), undefined);
  assert.equal(shapeFromClientInfo("Codex-MCP-Client"), undefined);
  assert.equal(shapeFromClientInfo(undefined), undefined);
});

test("shapeFromClientInfo: the grok-shell- prefix, whatever the server is named", () => {
  assert.equal(shapeFromClientInfo("grok-shell-subharness"), "grok");
  assert.equal(shapeFromClientInfo("grok-shell-my-helper"), "grok");
  assert.equal(shapeFromClientInfo("grok-shell-"), "grok");
  assert.equal(shapeFromClientInfo("grok-shell"), undefined);
  assert.equal(shapeFromClientInfo("Grok-Shell-x"), undefined);
  assert.equal(shapeFromClientInfo("not-grok-shell-x"), undefined);
  assert.equal(shapeFromClientInfo("grok"), undefined); // only an explicit client type names it bare
  assert.equal(shapeFromName("GROK"), "grok");
});
