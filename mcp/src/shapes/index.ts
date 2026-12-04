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
import { grok } from "./grok.ts";

export type ShapeId = "generic" | "gemini" | "codex" | "copilot" | "cursor" | "augment" | "devin" | "antigravity" | "cline" | "grok";

export interface Shape {
  id: ShapeId;
  register(server: McpServer, ops: Ops, cfg: Config): void;
}

export const SHAPES: Record<ShapeId, Shape> = { generic, gemini, cline, codex, copilot, cursor, augment, devin, antigravity, grok };
