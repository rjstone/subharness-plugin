import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { pluginAgents } from "./agents.ts";
import type { Backend } from "./backend.ts";
import { runAuth } from "./authcmd.ts";
import { loadConfig } from "./config.ts";
import type { Config } from "./config.ts";
import { Limiter } from "./limiter.ts";
import { OpencodeBackend } from "./opencode.ts";
import { TaskRegistry } from "./registry.ts";
import { checkInterruptedWorktrees } from "./runner.ts";
import { shapeFromArgs, shapeFromClientInfo, shapeFromEnv, shapeFromName } from "./client.ts";
import type { ShapeSource } from "./client.ts";
import type { ShapeId } from "./shapes/index.ts";
import { registerTools } from "./tools.ts";
import type { ToolDeps } from "./ops.ts";
import type { SandboxStatus } from "./sandbox.ts";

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
  /** Command-line arguments, read for `--client-type` (default: none). */
  argv: string[];
  /** Read for the harnesses' environment markers (default: process.env). */
  env: NodeJS.ProcessEnv;
  /** Writes one line to stderr (default: process.stderr). */
  log: (line: string) => void;
  /** Whether the OS sandbox can work here (default: probed once per process). */
  sandboxStatus: () => SandboxStatus;
}

const chosen = new WeakMap<McpServer, { id: ShapeId; source: ShapeSource }>();

/** The tool shape a server chose and what decided it; undefined until decided. */
export function chosenShape(server: McpServer): { id: ShapeId; source: ShapeSource } | undefined {
  return chosen.get(server);
}

/** Our own setting (command line, then SUBHARNESS_CLIENT_TYPE), then the harnesses' environment markers. */
function decideEarly(argv: string[], cfg: Config, env: NodeJS.ProcessEnv, log: (line: string) => void):
  { id: ShapeId; source: ShapeSource } | undefined {
  for (const [value, source] of [[shapeFromArgs(argv), "argument"], [cfg.clientType, "environment"]] as const) {
    if (value === undefined) continue;
    if (value === "" && source === "argument") {
      log("subharness: --client-type needs a value");
      continue;
    }
    const id = shapeFromName(value);
    if (id) return { id, source };
    log(`subharness: unknown client type "${value}", detecting instead`);
  }
  const id = shapeFromEnv(env);
  return id ? { id, source: "environment" } : undefined;
}

/**
 * Tools registered after connecting: without a declared tools capability the SDK installs its tools/list and
 * tools/call handlers (and the capability) only with the first tool, which it refuses once connected. A placeholder
 * tool installs them now; the two handlers are wrapped so a request that arrives before the shape is decided
 * registers `fallback` first.
 */
function prepareLateTools(server: McpServer, fallback: () => void): void {
  const low = server.server;
  const set = low.setRequestHandler;
  low.setRequestHandler = ((schema: unknown, handler: (...a: unknown[]) => unknown) => {
    const wrapped = schema === ListToolsRequestSchema || schema === CallToolRequestSchema
      ? (...a: unknown[]) => { fallback(); return handler(...a); }
      : handler;
    return (set as (s: unknown, h: unknown) => void).call(low, schema, wrapped);
  }) as typeof set;
  try {
    server.registerTool("subharness_pending", { description: "placeholder" }, () => ({ content: [] })).remove();
  } finally {
    low.setRequestHandler = set;
  }
}

/** The opencode backend for a config: our agents are injected only into a private server. */
export function defaultBackend(cfg: Config): Backend {
  return new OpencodeBackend(cfg, cfg.server.kind === "private" ? pluginAgents() : {});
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
  // No tools capability here: declaring it installs the SDK's tool handlers at once, before prepareLateTools can
  // wrap them. The first registered tool declares it (with listChanged).
  const server = new McpServer({ name: "subharness", version: serverVersion() });
  const toolDeps: ToolDeps = {
    cfg,
    backend: deps.backend ?? defaultBackend(cfg),
    registry,
    limiter: deps.limiter ?? new Limiter(Math.max(1, cfg.maxTasks)),
    processCwd: deps.processCwd ?? process.cwd(),
    progressMs: deps.progressMs,
    stopGraceMs: deps.stopGraceMs,
    env: deps.env,
    sandboxStatus: deps.sandboxStatus,
    argv1: process.argv[1],
  };
  const log = deps.log ?? ((line: string) => void process.stderr.write(`${line}\n`));
  const decide = (id: ShapeId, source: ShapeSource) => {
    if (chosen.has(server)) return;
    chosen.set(server, { id, source });
    log(`subharness: tool shape ${id} (${source})`);
    // The client lists the tools after `initialized` (or this is its tools/list): no list_changed per tool.
    const notify = server.sendToolListChanged;
    server.sendToolListChanged = () => {};
    try {
      registerTools(server, toolDeps, id);
    } finally {
      server.sendToolListChanged = notify;
    }
  };
  const early = decideEarly(deps.argv ?? [], cfg, deps.env ?? process.env, log);
  if (early) {
    decide(early.id, early.source);
  } else {
    // clientInfo arrives with `initialize`; decide when `initialized` follows, or on a tools request before it.
    // A tools request before `initialized` still has clientInfo from `initialize`.
    const fromClient = () => {
      const id = shapeFromClientInfo(server.server.getClientVersion()?.name);
      decide(id ?? "generic", id ? "client" : "default");
    };
    prepareLateTools(server, fromClient);
    const previous = server.server.oninitialized;
    server.server.oninitialized = () => {
      previous?.();
      fromClient();
    };
  }
  return server;
}

async function main(): Promise<void> {
  const cfg = loadConfig(process.env);
  const backend = defaultBackend(cfg);
  const server = createServer({ cfg, backend, argv: process.argv.slice(2) });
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
  (process.argv[2] === "auth" ? runAuth(process.argv.slice(3), process.env).then((code) => process.exit(code)) : main()).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
