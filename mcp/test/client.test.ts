import { test } from "node:test";
import assert from "node:assert/strict";
import { shapeFromArgs, shapeFromClientInfo, shapeFromEnv, shapeFromName } from "../src/client.ts";

test("shapeFromName: shape ids and harness aliases, any case", () => {
  for (const id of ["generic", "gemini", "codex", "copilot", "cursor", "augment", "devin", "antigravity", "cline"]) {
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
  assert.equal(shapeFromArgs(["--client-type"]), undefined);
  assert.equal(shapeFromArgs([]), undefined);
  assert.equal(shapeFromArgs(["--other", "gemini"]), undefined);
});

test("shapeFromEnv: markers checked in order", () => {
  assert.equal(shapeFromEnv({}), undefined);
  assert.equal(shapeFromEnv({ COPILOT_PLUGIN_ROOT: "/x" }), "copilot");
  assert.equal(shapeFromEnv({ GEMINI_CLI: "1" }), "gemini");
  assert.equal(shapeFromEnv({ CLINE_CONNECTOR_CLI_LAUNCH: "1" }), "cline");
  assert.equal(shapeFromEnv({ CLAUDECODE: "1" }), "generic");
  assert.equal(shapeFromEnv({ COPILOT_PLUGIN_ROOT: "/x", CLAUDECODE: "1" }), "copilot");
  assert.equal(shapeFromEnv({ GEMINI_CLI: "1", CLINE_CONNECTOR_CLI_LAUNCH: "1", CLAUDECODE: "1" }), "gemini");
  assert.equal(shapeFromEnv({ CLINE_CONNECTOR_CLI_LAUNCH: "1", CLAUDECODE: "1" }), "cline");
});

test("shapeFromClientInfo: exact client names only", () => {
  const names: Record<string, string> = {
    "claude-code": "generic", "gemini-cli-mcp-client": "gemini", "codex-mcp-client": "codex",
    "hermes-mcp-client": "augment", "@cline/core": "cline", "Visual Studio Code": "copilot",
    "Visual Studio Code - Insiders": "copilot", "Code - OSS": "copilot",
  };
  for (const [name, id] of Object.entries(names)) assert.equal(shapeFromClientInfo(name), id, name);
  assert.equal(shapeFromClientInfo("mcp-test-client"), undefined);
  assert.equal(shapeFromClientInfo("Codex-MCP-Client"), undefined);
  assert.equal(shapeFromClientInfo(undefined), undefined);
});
