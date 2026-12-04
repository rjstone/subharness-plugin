// Helpers shared by the shapes: agent-type mapping, the first words of a prompt, and the companion tools.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config } from "../config.ts";
import { EDITOR, READER, ToolError, statusLine, tool } from "../ops.ts";
import type { OpResult, Ops } from "../ops.ts";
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

/**
 * Refuses native parameters subharness can't honour, naming the first one set. `false` and an empty list ask for
 * nothing beyond the default, so they pass.
 */
export function refuseNative(a: Record<string, unknown>, names: string[]): void {
  for (const n of names) {
    const v = a[n];
    if (v === undefined || v === null || v === false || (Array.isArray(v) && v.length === 0)) continue;
    throw new ToolError(`${n} is not supported: subharness can't honour it; leave it out`);
  }
}

/** A native parameter subharness declares only to refuse it (see refuseNative). */
export const unsupported = (what: string) => z.unknown().optional().describe(`${what}; not supported by subharness (refused if set)`);

/** `text` with the result's warning (if any) as a paragraph before it, for shapes that build their own text. */
export function warned(r: OpResult, text: string): string {
  return r.warning ? `${r.warning}\n\n${text}` : text;
}

/** One line per task with the same fields as ops.list, its id labelled `idLabel`. */
export function taskLines(records: TaskRecord[], idLabel: string): string[] {
  return records.map((t) =>
    `- ${statusLine(t, idLabel)} | ${t.agent}${t.model ? ` on ${t.model}` : ""} | ${t.description} | ${new Date(t.createdAt).toISOString()}`);
}

type Names = Partial<Record<"wait" | "stop" | "list" | "models", string>>;

/** The generic wait/stop/list/models tools under the given names, for shapes whose harness lacks them. */
export function registerCompanions(
  server: McpServer, ops: Ops, cfg: Config, names: Names = {}, only: (keyof Names)[] = ["wait", "stop", "list", "models"],
): void {
  const want = new Set(only);
  if (want.has("wait")) server.registerTool(names.wait ?? "wait", {
    description:
      `Wait for one or more opencode subagent tasks and return their reports. Waits at most ${cfg.foregroundSeconds} s; a task still ` +
      "running then shows status running: call wait again.",
    inputSchema: {
      task_id: z.union([z.string(), z.array(z.string()).min(1)]).describe("A task_id or a list of them"),
      timeout_seconds: z.number().positive().optional().describe(`At most ${cfg.foregroundSeconds}`),
    },
  }, tool(async (a: { task_id: string | string[]; timeout_seconds?: number }, extra) => (await ops.wait(a, extra)).text));

  if (want.has("stop")) server.registerTool(names.stop ?? "stop", {
    description: "Stop a running or queued opencode subagent task. Returns what it had written so far.",
    inputSchema: { task_id: z.string().describe("The task_id to stop") },
  }, tool(async (a: { task_id: string }) => (await ops.stop(a)).text));

  if (want.has("list")) server.registerTool(names.list ?? "list", {
    description: "List opencode subagent tasks (newest first, with status and worktree) and the two agent types the spawn tool can use.",
    inputSchema: {},
  }, tool(async () => (await ops.list()).text));

  if (want.has("models")) server.registerTool(names.models ?? "models", {
    description: "List the models opencode can use, as provider/model ids for the model argument of the spawn tool.",
    inputSchema: { filter: z.string().optional().describe("Only models whose id or name contains every word of this") },
  }, tool(async (a: { filter?: string }) => (await ops.models(a)).text));
}

const RESUME_REFUSAL = "resume continues the existing task; its agent and worktree can't change";

/**
 * Refuses a resume that also asks for isolation or for another agent type than the task has. A reader-like name is
 * accepted for any task (some harnesses require a type on every call); the editor's name needs an editor task (an unknown id can only be adopted read-only).
 */
export async function checkResume(ops: Ops, id: string, agentType: string | undefined, isolation: string | undefined, model?: string): Promise<void> {
  if (isolation) throw new ToolError(RESUME_REFUSAL);
  if (model !== undefined) throw new ToolError("resume keeps the task's model; model can't change");
  if (agentType === undefined) return;
  const wanted = mapAgentType(agentType, false).subagent_type;
  const rec = (await ops.list()).records.find((r) => r.id === id);
  if (wanted !== READER && wanted !== EDITOR) throw new ToolError(RESUME_REFUSAL);
  if (wanted === EDITOR && rec?.agent !== EDITOR) throw new ToolError(RESUME_REFUSAL);
}

/** Where a started task's worktree is, as one line ("" when it has none). */
export function worktreeLine(rec: TaskRecord): string {
  return rec.worktree ? `\nWorktree: ${rec.worktree.path} (${rec.worktree.branch})` : "";
}

/** stop, list and models for the shapes that label ids `agent_id`; `spawn` names the tool whose agent types list shows. */
export function registerAgentIdCompanions(server: McpServer, ops: Ops, spawn: string): void {
  server.registerTool("stop", {
    description: "Stop a running or queued opencode subagent. Returns what it had written so far.",
    inputSchema: { agent_id: z.string().describe("The agent_id to stop") },
  }, tool(async (a: { agent_id: string }) => (await ops.stop({ task_id: a.agent_id }, "agent_id")).text));

  server.registerTool("list", {
    description: `List opencode subagents (newest first, with status and worktree) and the agent types ${spawn} can use.`,
    inputSchema: {},
  }, tool(async () => {
    const recs = (await ops.list()).records;
    const lines = recs.length ? taskLines(recs, "agent_id") : ["No agents."];
    return `Agents:\n${lines.join("\n")}\n\nAgent types: ${READER} (read-only, the default), ${EDITOR} (edits; needs isolation: "worktree").`;
  }));

  server.registerTool("models", {
    description: `List the models opencode can use, as provider/model ids for the model argument of ${spawn}.`,
    inputSchema: { filter: z.string().optional().describe("Only models whose id or name contains every word of this") },
  }, tool(async (a: { filter?: string }) => (await ops.models(a)).text));
}

