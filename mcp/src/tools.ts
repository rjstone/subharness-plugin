// The MCP tools: the core operations (ops.ts) registered under one tool shape (shapes/).
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createOps } from "./ops.ts";
import type { ToolDeps } from "./ops.ts";
import { registerConfig } from "./shapes/common.ts";
import { SHAPES } from "./shapes/index.ts";
import type { ShapeId } from "./shapes/index.ts";

export { pathForms, statusLine } from "./ops.ts";
export type { ToolDeps } from "./ops.ts";

export function registerTools(server: McpServer, deps: ToolDeps, shape: ShapeId = "generic"): void {
  const s = SHAPES[shape];
  if (!s) throw new Error(`unknown tool shape "${shape}"`);
  // Every shape's input objects are strict: an unknown key is an error naming it, never silently dropped.
  // Shapes pass raw Zod shapes as inputSchema (not z.object): this wrapper builds the object.
  const register = server.registerTool;
  server.registerTool = ((name: string, config: { inputSchema?: z.ZodRawShape }, cb: unknown) =>
    (register as (...a: unknown[]) => unknown).call(server, name, { ...config, inputSchema: z.object(config.inputSchema ?? {}).strict() }, cb)
  ) as unknown as typeof register;
  try {
    const ops = createOps(server, deps);
    s.register(server, ops, deps.cfg);
    registerConfig(server, ops);
  } finally {
    server.registerTool = register;
  }
}
