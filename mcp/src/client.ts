// Which tool shape a client gets: from our own setting (command line or SUBHARNESS_CLIENT_TYPE), environment markers
// the harness sets, or the name the client sends in `initialize` (least reliable: it can change without warning).
import type { ShapeId } from "./shapes/index.ts";

export type ShapeSource = "argument" | "environment" | "client" | "default";

const NAMES: Record<string, ShapeId> = {
  generic: "generic", gemini: "gemini", codex: "codex", copilot: "copilot", cursor: "cursor", augment: "augment",
  devin: "devin", antigravity: "antigravity", cline: "cline",
  claude: "generic", "claude-code": "generic", kiro: "generic", amp: "generic",
  vscode: "copilot", "vs-code": "copilot", auggie: "augment", agy: "antigravity",
};

/** A shape id or harness name, any case. */
export function shapeFromName(name: string): ShapeId | undefined {
  const key = name.trim().toLowerCase();
  return Object.hasOwn(NAMES, key) ? NAMES[key] : undefined;
}

/** The raw value of `--client-type X` or `--client-type=X`. */
export function shapeFromArgs(argv: string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--client-type") return argv[i + 1];
    if (a.startsWith("--client-type=")) return a.slice("--client-type=".length);
  }
  return undefined;
}

const MARKERS: [string, ShapeId][] = [
  ["COPILOT_PLUGIN_ROOT", "copilot"],
  ["GEMINI_CLI", "gemini"],
  ["CLINE_CONNECTOR_CLI_LAUNCH", "cline"],
  ["CLAUDECODE", "generic"],
];

/** The first environment marker a harness sets for its MCP servers, in this order. */
export function shapeFromEnv(env: NodeJS.ProcessEnv): ShapeId | undefined {
  for (const [name, id] of MARKERS) if (env[name]) return id;
  return undefined;
}

const CLIENTS: Record<string, ShapeId> = {
  "claude-code": "generic",
  "gemini-cli-mcp-client": "gemini",
  "codex-mcp-client": "codex",
  "hermes-mcp-client": "augment",
  "@cline/core": "cline",
  "Visual Studio Code": "copilot",
  "Visual Studio Code - Insiders": "copilot",
  "Code - OSS": "copilot",
};

/** `clientInfo.name` from `initialize`, exact match only. */
export function shapeFromClientInfo(name: string | undefined): ShapeId | undefined {
  return name !== undefined && Object.hasOwn(CLIENTS, name) ? CLIENTS[name] : undefined;
}
