// Helpers shared by the shapes: agent-type mapping, the first words of a prompt, and the companion tools.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SHELL_MODES } from "../config.ts";
import type { Config, ShellMode } from "../config.ts";
import { EDITOR, READER, ToolError, failed, pollReport, report, statusLine, tool } from "../ops.ts";
import type { OpResult, Ops, ToolResult } from "../ops.ts";
import type { TaskRecord } from "../registry.ts";

const READER_TYPES = new Set([
  "explore", "subagent_explore", "research", "codebase_investigator", "generalist", "general-purpose", "subagent_general", READER,
]);

/**
 * Maps a harness's agent-type name to subharness's. Reader-like names (and none) give the reader; the editor name
 * gives the editor (worktree unless `worktree` is false: the editor in cwd). `editing` (the harness's own isolation:
 * "worktree") lifts a reader-like name to the editor in a worktree; with no name (a shape without agent types) `worktree: true`
 * does too. An explicit reader-like name with a bare `worktree: true` is an error, and a bare `worktree: false` on one
 * stays a reader (a request is never silently widened). Any other name passes through unchanged so `ops.agent` refuses it.
 */
export function mapAgentType(name: string | undefined, editing: boolean, worktree?: boolean): { subagent_type: string; worktree?: boolean } {
  if (editing && worktree === false) throw new ToolError('isolation: "worktree" and worktree: false disagree; set one');
  const wt = editing || worktree === true ? true : worktree;
  // A reader-like name with a bare `worktree: true` asks for two things at once: refuse it rather than pick one.
  if (name !== undefined && READER_TYPES.has(name) && !editing && worktree === true) {
    throw new ToolError(`worktree: true is not valid for the read-only agent type "${name}": ask for the editor with the agent type ${EDITOR} (or the harness's own isolation: "worktree"), or leave worktree out to stay read-only`);
  }
  if (name === EDITOR) return { subagent_type: EDITOR, worktree: wt ?? true };
  if (name === undefined || READER_TYPES.has(name)) return wt === true ? { subagent_type: EDITOR, worktree: true } : { subagent_type: READER };
  return { subagent_type: name };
}

/** The `worktree` parameter every shape declares. */
export const worktreeField = z.boolean().optional().describe(
  "Editor only: true works in a new git worktree on its own branch, false edits the project directory itself");

/** The `shell` parameter every shape declares. */
export const shellField = z.enum(SHELL_MODES as [ShellMode, ...ShellMode[]]).optional().describe(
  "Editor only: its shell mode (none, sandbox, allowlist or unsandboxed); default sandbox on subharness's private server, none on a shared or URL server");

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

  if (want.has("models")) registerModels(server, ops, "the spawn tool", names.models);
}

/** The read-only `config` tool, the same in every shape. */
export function registerConfig(server: McpServer, ops: Ops): void {
  server.registerTool("config", {
    description: "Read-only: report the opencode configuration this server sees, so a provider that is missing or not working can be fixed. "
      + "Shows the settings in effect, the config file to edit and where keys live, which providers are in play and whether each has a key, "
      + "and how to add a provider or a key (without ever showing a key). `provider` lists known providers matching those words; "
      + "`all` lists every known provider (about 4,000 tokens).",
    inputSchema: {
      provider: z.string().optional().describe("Only known providers whose id or name contains every word of this"),
      all: z.boolean().optional().describe("List every known provider (large)"),
    },
  }, tool(async (a: { provider?: string; all?: boolean }) => (await ops.config(a)).text));
}

/** The models tool; `spawn` names what its ids are for (the model argument of that tool). */
export function registerModels(server: McpServer, ops: Ops, spawn: string, name = "models"): void {
  server.registerTool(name, {
    description: `List the models opencode can use, as provider/model ids for the model argument of ${spawn}.`,
    inputSchema: { filter: z.string().optional().describe("Only models whose id or name contains every word of this") },
  }, tool(async (a: { filter?: string }) => (await ops.models(a)).text));
}

const RESUME_REFUSAL = "resume continues the existing task; its agent and worktree can't change";

/**
 * Refuses a resume that also asks for isolation, a worktree, a shell mode or for another agent type than the task has. A reader-like name is
 * accepted for any task (some harnesses require a type on every call); the editor's name needs an editor task (an unknown id can only be adopted read-only).
 */
export async function checkResume(
  ops: Ops, id: string, agentType: string | undefined, isolation: string | undefined, model?: string, more: { worktree?: boolean; shell?: string } = {},
): Promise<void> {
  if (isolation || more.worktree !== undefined || more.shell !== undefined) throw new ToolError(RESUME_REFUSAL);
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
  }, tool(async () => agentList((await ops.list()).records, "No agents.")));

  registerModels(server, ops, spawn);
}

/** Tasks listed with `agent_id` labels, and the two agent types. */
export function agentList(records: TaskRecord[], empty: string): string {
  const lines = records.length ? taskLines(records, "agent_id") : [empty];
  return `Agents:\n${lines.join("\n")}\n\nAgent types: ${READER} (read-only, the default), ${EDITOR} (edits; needs worktree: true or false).`;
}

const NOW_S = 0.001;

export interface ReadTool {
  name: string;
  /** The tool's id parameter (agent_id in every shape so far). */
  idParam: string;
  /** The boolean that asks to wait (wait, block). */
  waitParam: string;
  /** Seconds waited when the caller sets no timeout. */
  timeoutDefault: number;
  /** The tool that resumes a task, named in an interruption note. */
  resumeTool: string;
  /** How to follow a task still running ("call X with this agent_id"). */
  hint: string;
  description: string;
  /** Accept timeout 0 as "status now" (Augment). */
  zeroMeansNow?: boolean;
}

/**
 * A read tool: one task's status and report by id, waiting (up to the foreground limit) only when asked; otherwise
 * the status at once. Copilot read_agent, Augment get-subagent-result, Devin read_subagent.
 */
export function registerReadTool(server: McpServer, ops: Ops, cfg: Config, t: ReadTool): void {
  const max = cfg.foregroundSeconds;
  const timeout = t.zeroMeansNow ? z.number().min(0) : z.number().positive();
  server.registerTool(t.name, {
    description: `${t.description} Waits at most ${max} s.`,
    inputSchema: {
      [t.idParam]: z.string().describe("The agent_id"),
      [t.waitParam]: z.boolean().optional().describe("Wait until it finishes or the timeout; default false returns the current status"),
      timeout: timeout.optional().describe(`Seconds to wait (default ${t.timeoutDefault}, max ${max} s${t.zeroMeansNow ? "; 0 = status now" : ""})`),
    },
  }, tool(async (a: Record<string, unknown>, extra): Promise<ToolResult> => {
    const asked = a[t.waitParam] ? Math.min((a.timeout as number | undefined) ?? t.timeoutDefault, max) : 0;
    const r = await ops.wait({ task_id: a[t.idParam] as string, timeout_seconds: asked > 0 ? asked : NOW_S }, extra);
    if (r.records.length !== 1) return { content: [{ type: "text", text: r.text }], isError: true };
    const rec = r.records[0];
    const note = r.notes[rec.id] && resumeNote(r.notes[rec.id], t.resumeTool);
    return { content: [{ type: "text", text: `${note ? `${note}\n\n` : ""}${pollReport(rec, "agent_id", t.name)}` }] };
  }));
}

/**
 * A spawn or resume result: in the background, `background(rec)` (the shape's own words); in the foreground, the
 * report (an error when the run failed), its id labelled `idLabel`. Either way after the warning, if any.
 */
export function started(r: OpResult, hint: string, background: (rec: TaskRecord) => string, idLabel = "agent_id"): ToolResult {
  if (r.records.length !== 1) return { content: [{ type: "text", text: r.text }], isError: true };
  const rec = r.records[0];
  if (r.background) return { content: [{ type: "text", text: warned(r, background(rec)) }] };
  return { content: [{ type: "text", text: warned(r, report(rec, idLabel, hint)) }], isError: failed(r) ? true : undefined };
}

