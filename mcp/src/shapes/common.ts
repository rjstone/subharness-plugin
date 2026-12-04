// Helpers shared by the shapes: agent-type mapping, the first words of a prompt, and the companion tools.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config } from "../config.ts";
import { EDITOR, READER, statusLine, tool } from "../ops.ts";
import type { Ops } from "../ops.ts";
import type { TaskRecord } from "../registry.ts";

const READER_TYPES = new Set([
  "explore", "subagent_explore", "research", "codebase_investigator", "generalist", "general-purpose", "subagent_general", READER,
]);

/**
 * Maps a harness's agent-type name to subharness's. Reader-like names (and none) give the reader unless `editing`;
 * the editor name or `editing` gives the editor in a worktree; any other name passes through unchanged so
 * `ops.agent` refuses it with its usual text.
 */
export function mapAgentType(name: string | undefined, editing: boolean): { subagent_type: string; isolation?: "worktree" } {
  if (name === EDITOR || (editing && (name === undefined || READER_TYPES.has(name)))) return { subagent_type: EDITOR, isolation: "worktree" };
  if (name === undefined || READER_TYPES.has(name)) return { subagent_type: READER };
  return { subagent_type: name };
}

/** The first five words of `prompt`, or a fixed label when it is blank. */
export function firstWords(prompt: string): string {
  const w = prompt.trim().split(/\s+/).filter(Boolean).slice(0, 5).join(" ");
  return w || "subagent task";
}

/** `note` (an ops.wait remark) with its neutral "A follow-up message resumes it." worded as `tool` resumes it. */
export function resumeNote(note: string, tool: string): string {
  return note.replace("A follow-up message resumes it.", `${tool} resumes it.`);
}

/** One line per task with the same fields as ops.list, its id labelled `idLabel`. */
export function taskLines(records: TaskRecord[], idLabel: string): string[] {
  return records.map((t) =>
    `- ${statusLine(t, idLabel)} | ${t.agent}${t.model ? ` on ${t.model}` : ""} | ${t.description} | ${new Date(t.createdAt).toISOString()}`);
}

type Names = Partial<Record<"wait" | "stop" | "list" | "models", string>>;

/** The generic wait/stop/list/models tools under the given names, for shapes whose harness lacks them. */
export function registerCompanions(server: McpServer, ops: Ops, cfg: Config, names: Names = {}): void {
  server.registerTool(names.wait ?? "wait", {
    description:
      `Wait for one or more opencode subagent tasks and return their reports. Waits at most ${cfg.foregroundSeconds} s; a task still ` +
      "running then shows status running: call wait again.",
    inputSchema: {
      task_id: z.union([z.string(), z.array(z.string()).min(1)]).describe("A task_id or a list of them"),
      timeout_seconds: z.number().positive().optional().describe(`At most ${cfg.foregroundSeconds}`),
    },
  }, tool(async (a: { task_id: string | string[]; timeout_seconds?: number }, extra) => (await ops.wait(a, extra)).text));

  server.registerTool(names.stop ?? "stop", {
    description: "Stop a running or queued opencode subagent task. Returns what it had written so far.",
    inputSchema: { task_id: z.string().describe("The task_id to stop") },
  }, tool(async (a: { task_id: string }) => (await ops.stop(a)).text));

  server.registerTool(names.list ?? "list", {
    description: "List opencode subagent tasks (newest first, with status and worktree) and the two agent types the spawn tool can use.",
    inputSchema: {},
  }, tool(async () => (await ops.list()).text));

  server.registerTool(names.models ?? "models", {
    description: "List the models opencode can use, as provider/model ids for the model argument of the spawn tool.",
    inputSchema: { filter: z.string().optional().describe("Only models whose id or name contains every word of this") },
  }, tool(async (a: { filter?: string }) => (await ops.models(a)).text));
}

