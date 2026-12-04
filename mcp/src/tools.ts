// The MCP tools: the core operations (ops.ts) registered under one tool shape (shapes/).
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createOps } from "./ops.ts";
import type { ToolDeps } from "./ops.ts";
import { SHAPES } from "./shapes/index.ts";
import type { ShapeId } from "./shapes/index.ts";

export { pathForms, statusLine } from "./ops.ts";
export type { ToolDeps } from "./ops.ts";

export function registerTools(server: McpServer, deps: ToolDeps, shape: ShapeId = "generic"): void {
  const s = SHAPES[shape];
  if (!s) throw new Error(`unknown tool shape "${shape}"`);
  s.register(server, createOps(server, deps), deps.cfg);
}
