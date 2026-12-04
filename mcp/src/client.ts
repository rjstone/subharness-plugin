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

/** The raw value of `--client-type X` or `--client-type=X`; "" when the flag has no value (last, or before `--x`). */
export function shapeFromArgs(argv: string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--client-type") {
      const v = argv[i + 1];
      return v === undefined || v.startsWith("--") ? "" : v;
    }
    if (a.startsWith("--client-type=")) return a.slice("--client-type=".length);
  }
  return undefined;
}

/**
 * Environment markers: only the plugin-scoped COPILOT_PLUGIN_ROOT. Session-wide ones (CLAUDECODE, GEMINI_CLI,
 * CLINE_CONNECTOR_CLI_LAUNCH) are inherited by every shell the harness starts, so another harness launched from
 * there would carry them; those harnesses are covered by the default, our own setting or clientInfo instead.
 */
export function shapeFromEnv(env: NodeJS.ProcessEnv): ShapeId | undefined {
  return env.COPILOT_PLUGIN_ROOT ? "copilot" : undefined;
}

const CLIENTS: Record<string, ShapeId> = {
  "claude-code": "generic",
  "gemini-cli-mcp-client": "gemini",
  "codex-mcp-client": "codex",
  "copilot-cli": "copilot",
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
