import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { pluginAgents } from "./agents.ts";
import type { Backend } from "./backend.ts";
import { loadConfig } from "./config.ts";
import type { Config } from "./config.ts";
import { Limiter } from "./limiter.ts";
import { OpencodeBackend } from "./opencode.ts";
import { TaskRegistry } from "./registry.ts";
import { checkInterruptedWorktrees } from "./runner.ts";
import { registerTools } from "./tools.ts";

// Set by scripts/bundle.mjs from plugin.config.json; undefined when run unbundled.
declare const __SUBHARNESS_VERSION__: string | undefined;

export function serverVersion(): string {
  if (typeof __SUBHARNESS_VERSION__ !== "undefined") return __SUBHARNESS_VERSION__;
  const url = new URL("../../plugin.config.json", import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")).version as string;
}

export interface Deps {
  cfg: Config;
  backend: Backend;
  registry: TaskRegistry;
  limiter: Limiter;
  /** Last-resort project directory (default: process.cwd()). */
  processCwd: string;
  progressMs: number;
  stopGraceMs: number;
}

/** The opencode backend for a config: our agents are injected only into a private server. */
export function defaultBackend(cfg: Config): Backend {
  return new OpencodeBackend(cfg, cfg.server.kind === "private" ? pluginAgents({ editorShell: cfg.editorShell }) : {});
}

/**
 * Builds the server. Missing deps come from the environment; the registry is `<stateDir>/tasks.json`, shared with
 * the servers of other Claude Code windows. Tasks whose server is gone are marked interrupted (failed if their
 * worktree's `.git` was changed); another live server's tasks are left alone. The backend starts on first use.
 */
export function createServer(deps: Partial<Deps> = {}): McpServer {
  const cfg = deps.cfg ?? loadConfig(process.env);
  const registry = deps.registry ?? TaskRegistry.load(join(cfg.stateDir, "tasks.json"));
  registry.markRunningInterrupted();
  checkInterruptedWorktrees(registry); // a run cut short by the last server's exit skipped its .git check
  registry.prune();
  const server = new McpServer(
    { name: "subharness", version: serverVersion() },
    { capabilities: { tools: {} } },
  );
  registerTools(server, {
    cfg,
    backend: deps.backend ?? defaultBackend(cfg),
    registry,
    limiter: deps.limiter ?? new Limiter(Math.max(1, cfg.maxTasks)),
    processCwd: deps.processCwd ?? process.cwd(),
    progressMs: deps.progressMs,
    stopGraceMs: deps.stopGraceMs,
  });
  return server;
}

async function main(): Promise<void> {
  const cfg = loadConfig(process.env);
  const backend = defaultBackend(cfg);
  const server = createServer({ cfg, backend });
  let exiting = false;
  const exit = (code: number) => {
    if (exiting) return;
    exiting = true;
    backend.stop().catch(() => {}).finally(() => process.exit(code));
  };
  process.on("SIGINT", () => exit(130));
  process.on("SIGTERM", () => exit(143));
  process.on("SIGHUP", () => exit(129));
  process.stdin.on("end", () => exit(0));
  process.stdin.on("close", () => exit(0));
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
