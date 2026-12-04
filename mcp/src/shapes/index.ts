// Tool shapes: the names and parameters a harness's own subagent tools use, each translated into the same core
// operations (ops.ts).
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config } from "../config.ts";
import type { Ops } from "../ops.ts";
import { cline } from "./cline.ts";
import { codex } from "./codex.ts";
import { antigravity } from "./antigravity.ts";
import { augment } from "./augment.ts";
import { copilot } from "./copilot.ts";
import { cursor } from "./cursor.ts";
import { devin } from "./devin.ts";
import { gemini } from "./gemini.ts";
import { generic } from "./generic.ts";

export type ShapeId = "generic" | "gemini" | "codex" | "copilot" | "cursor" | "augment" | "devin" | "antigravity" | "cline";

export interface Shape {
  id: ShapeId;
  register(server: McpServer, ops: Ops, cfg: Config): void;
}

// Shapes not written yet are missing; later tasks add them.
export const SHAPES = { generic, gemini, cline, codex, copilot, cursor, augment, devin, antigravity } as Record<ShapeId, Shape>;
