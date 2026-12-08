// The Cursor shape: Task (Cursor's subagent tool), plus the generic wait/stop/list/models companions.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config, ShellMode } from "../config.ts";
import { EDITOR, READER, failed, tool } from "../ops.ts";
import type { Ops, ToolResult } from "../ops.ts";
import { checkResume, mapAgentType, refuseNative, registerCompanions, unsupported, shellField, worktreeField } from "./common.ts";
import type { Shape } from "./index.ts";

function register(server: McpServer, ops: Ops, cfg: Config): void {
  server.registerTool("Task", {
    description:
      "Launch a subagent on an opencode model with a complete prompt (it sees nothing of this conversation). It is read-only " +
      `(${READER}) unless isolation: "worktree" is set: it then works as ${EDITOR} in a new git worktree on its own branch. ` +
      "A foreground call waits for the answer; run_in_background returns a task_id to follow with wait. " +
      "Pass resume with an earlier task_id to continue that task with prompt as the next message.",
    inputSchema: {
      description: z.string().min(1).describe("3-5 word summary of the task"),
      prompt: z.string().min(1).describe("The full task with all context (with resume, the next message)"),
      subagent_type: z.string().optional().describe("explore or generalPurpose (read-only); subharness-editor edits"),
      model: z.string().optional().describe('Model as "provider/model[#variant]" or loose words (see models)'),
      resume: z.string().optional().describe("A task_id to continue instead of starting a new task"),
      run_in_background: z.boolean().optional().describe("Return a task_id at once instead of waiting"),
      isolation: z.enum(["worktree"]).optional().describe("Run in a new git worktree so the subagent may edit files"),
      worktree: worktreeField,
      shell: shellField,
      attachments: unsupported("Image attachments"),
    },
  }, tool(async (a: {
    description: string; prompt: string; subagent_type?: string; model?: string; resume?: string;
    run_in_background?: boolean; isolation?: "worktree"; worktree?: boolean; shell?: ShellMode; attachments?: unknown;
  }, extra): Promise<ToolResult> => {
    refuseNative(a, ["attachments"]);
    if (a.resume) {
      await checkResume(ops, a.resume, a.subagent_type === "generalPurpose" ? undefined : a.subagent_type, a.isolation, a.model, { worktree: a.worktree, shell: a.shell });
      const r = await ops.sendMessage({ task_id: a.resume, message: a.prompt, run_in_background: a.run_in_background }, extra);
      return { content: [{ type: "text", text: r.text }], isError: failed(r) ? true : undefined };
    }
    const type = a.subagent_type === "generalPurpose" ? "general-purpose" : a.subagent_type;
    const r = await ops.agent({
      ...mapAgentType(type, a.isolation === "worktree", a.worktree), shell: a.shell,
      prompt: a.prompt, description: a.description, model: a.model, run_in_background: a.run_in_background,
    }, extra);
    return { content: [{ type: "text", text: r.text }], isError: failed(r) ? true : undefined };
  }));

  registerCompanions(server, ops, cfg);
}

export const cursor: Shape = { id: "cursor", register };
