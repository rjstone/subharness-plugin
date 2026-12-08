// The Grok Build shape: spawn_subagent, get_command_or_subagent_output and kill_command_or_subagent (Grok's own
// subagent tools), plus the models companion.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config, ShellMode } from "../config.ts";
import { EDITOR, READER, ToolError, pollReport, report, tool } from "../ops.ts";
import type { OpResult, Ops, ToolResult } from "../ops.ts";
import { checkResume, mapAgentType, registerModels, resumeNote, started as startedIn, taskLines, worktreeLine, shellField } from "./common.ts";
import type { Shape } from "./index.ts";

const HINT = "call get_command_or_subagent_output with this subagent_id";
const NOW_S = 0.001;
const MAX_TIMEOUT_MS = 3_600_000;

/** `asked` is the background argument: a foreground call that outlasted the limit says it moved, not that it started. */
const started = (r: OpResult, asked: boolean, resumed = false): ToolResult =>
  startedIn(r, HINT, (rec) => asked
    ? `Background subagent ${resumed ? "continued" : "started"} (subagent_id=${rec.id}).${worktreeLine(rec)}`
    : report(rec, "subagent_id", HINT), "subagent_id");

function register(server: McpServer, ops: Ops, cfg: Config): void {
  const max = cfg.foregroundSeconds;

  server.registerTool("spawn_subagent", {
    description:
      "Start a subagent on an opencode model that works on a task independently and reports back.\n\n" +
      "## Usage notes\n" +
      "- background is true by default. The call then returns a subagent_id immediately. To wait for it, use " +
      "get_command_or_subagent_output.\n" +
      `- With background false, the call waits up to ${max} s for the subagent to finish and returns its final message and ` +
      "subagent_id. If it is still running then, the call returns its subagent_id and the subagent keeps running in the background.\n" +
      "- A subagent starts with a new conversation and does not see yours, so put everything it needs in the prompt. " +
      "This tool has no parameter for an agent type or role: put the role in the prompt.\n" +
      `- By default (isolation none) the subagent is a read-only reader (${READER}): it reads, searches and answers but cannot change files. ` +
      `Set isolation to "worktree" to let it change files: it then works as ${EDITOR} in a new git worktree on its own branch, ` +
      "your workspace is untouched, and the result gives the worktree path.\n" +
      "- To continue a finished subagent, pass its subagent_id in resume_from. The same subagent continues with its earlier " +
      "context (the subagent_id stays the same) and prompt is the next message. Its isolation and model can't change.",
    inputSchema: {
      prompt: z.string().min(1).describe("The full task prompt for the subagent to execute (with resume_from, the next message)."),
      description: z.string().min(1).describe("Short description of the task (3-5 words)."),
      background: z.boolean().optional().describe("Returns immediately with a subagent_id. Use the task output tool to retrieve results. This is set to true by default."),
      isolation: z.enum(["none", "worktree"]).nullable().optional().describe(
        'Isolation mode: "none" (default, a read-only reader) or "worktree" (an editor in its own git worktree; its edits do not affect your workspace).'),
      resume_from: z.string().nullable().optional().describe("Resume from a previously completed subagent's conversation. Pass the subagent_id returned by a prior spawn_subagent call."),
      worktree: z.boolean().nullable().optional().describe("Editor only: true works in a new git worktree (the same as isolation worktree); false stays a reader"),
      shell: shellField.nullable(),
      cwd: z.string().nullable().optional().describe('Explicit project directory for the subagent. Mutually exclusive with isolation="worktree". Not allowed with resume_from.'),
      model: z.string().nullable().optional().describe('Optional model as "provider/model[#variant]" or loose words (see models). Do not pass if resume_from is set.'),
    },
  }, tool(async (a: {
    prompt: string; description: string; background?: boolean; isolation?: "none" | "worktree" | null; worktree?: boolean | null; shell?: ShellMode | null;
    resume_from?: string | null; cwd?: string | null; model?: string | null;
  }, extra): Promise<ToolResult> => {
    const worktree = a.isolation === "worktree" || a.worktree === true;
    const background = a.background ?? true;
    if (a.cwd != null && a.cwd !== "" && worktree) throw new ToolError('cwd and isolation: "worktree" are mutually exclusive');
    if (a.resume_from === "") throw new ToolError("resume_from is empty: pass the subagent_id of an earlier subagent, or leave it out");
    if (a.resume_from != null) {
      if (a.cwd != null) throw new ToolError("cwd can't be used with resume_from: the resumed subagent keeps its directory");
      await checkResume(ops, a.resume_from, undefined, worktree ? "worktree" : undefined, a.model ?? undefined, { worktree: a.worktree ?? undefined, shell: a.shell ?? undefined });
      return started(await ops.sendMessage({ task_id: a.resume_from, message: a.prompt, run_in_background: background }, extra), background, true);
    }
    return started(await ops.agent({
      ...mapAgentType(undefined, a.isolation === "worktree", a.worktree ?? undefined), shell: a.shell ?? undefined,
      prompt: a.prompt, description: a.description, model: a.model ?? undefined, run_in_background: background, cwd: a.cwd ?? undefined,
    }, extra), background);
  }));

  server.registerTool("get_command_or_subagent_output", {
    description:
      "Get the output and status of opencode subagents.\n\n" +
      "- Pass the subagent_ids from spawn_subagent in task_ids. Leave task_ids empty to list all subagents with their status.\n" +
      `- Set timeout_ms to wait up to that long for all the tasks to finish (at most ${max * 1000} ms: longer values are cut to that). ` +
      "Leave it out to get the current status immediately. A subagent still running when the wait ends shows status running: call again.\n" +
      "- The result has the report and the status of each subagent.",
    inputSchema: {
      task_ids: z.array(z.string()).optional().describe("One or more task IDs (subagent_ids). Empty lists all."),
      timeout_ms: z.number().int().min(0).max(MAX_TIMEOUT_MS).nullable().optional().describe(
        `How long to wait in milliseconds. Capped at ${max * 1000}. Leave it out or pass 0 to return at once.`),
    },
  }, tool(async (a: { task_ids?: string[]; timeout_ms?: number | null }, extra): Promise<string | ToolResult> => {
    const ids = a.task_ids ?? [];
    if (ids.length === 0) {
      const recs = (await ops.list()).records;
      return `Subagents:\n${(recs.length ? taskLines(recs, "subagent_id") : ["No subagents."]).join("\n")}`;
    }
    const ms = a.timeout_ms ?? 0;
    const r = await ops.wait({ task_id: ids, timeout_seconds: ms > 0 ? Math.min(ms / 1000, max) : NOW_S }, extra);
    const text = r.records.map((rec) => {
      const note = r.notes[rec.id] && resumeNote(r.notes[rec.id], "spawn_subagent with resume_from");
      return `${note ? `${note}\n\n` : ""}${pollReport(rec, "subagent_id", "get_command_or_subagent_output")}`;
    }).join("\n\n---\n\n");
    return { content: [{ type: "text", text: text || r.text }], isError: r.records.length === 0 ? true : undefined };
  }));

  server.registerTool("kill_command_or_subagent", {
    description: "Stop a running or queued opencode subagent. Returns what it had written so far. The tool succeeds if the subagent stopped or had already finished.",
    inputSchema: { task_id: z.string().describe("ID of the task to stop (a subagent_id).") },
  }, tool(async (a: { task_id: string }) => (await ops.stop({ task_id: a.task_id }, "subagent_id")).text));

  registerModels(server, ops, "spawn_subagent");
}

export const grok: Shape = { id: "grok", register };
