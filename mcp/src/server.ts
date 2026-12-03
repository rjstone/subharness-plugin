import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

// Set by scripts/bundle.mjs from plugin.config.json; undefined when run unbundled.
declare const __SUBHARNESS_VERSION__: string | undefined;

export function serverVersion(): string {
  if (typeof __SUBHARNESS_VERSION__ !== "undefined") return __SUBHARNESS_VERSION__;
  const url = new URL("../../plugin.config.json", import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")).version as string;
}

// Dependencies of the server (filled in by later tasks: config, registry, backend).
export interface Deps {}

export function createServer(_deps: Partial<Deps> = {}): McpServer {
  const server = new McpServer(
    { name: "subharness", version: serverVersion() },
    { capabilities: { tools: {} } },
  );
  return server;
}

async function main(): Promise<void> {
  const server = createServer();
  await server.connect(new StdioServerTransport());
}

function isMain(): boolean {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
