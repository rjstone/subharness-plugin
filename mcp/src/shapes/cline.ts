// The Cline shape: spawn_agent, plus the companions Cline lacks.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config, ShellMode } from "../config.ts";
import { EDITOR, READER, failed, tool } from "../ops.ts";
import type { Ops, ToolResult } from "../ops.ts";
import { firstWords, mapAgentType, registerCompanions, shellField, worktreeField } from "./common.ts";
import type { Shape } from "./index.ts";

function register(server: McpServer, ops: Ops, cfg: Config): void {
  server.registerTool("spawn_agent", {
    description:
      "Run a subagent on an opencode model with its own system prompt and task, and return its report. It is read-only " +
      `(${READER}) unless isolation: "worktree" is set: it then works as ${EDITOR} in a new git worktree on its own branch. ` +
      "A call that outlasts the foreground limit moves to the background and returns a task_id for wait.",
    inputSchema: {
      systemPrompt: z.string().describe("The subagent's role and rules"),
      task: z.string().min(1).describe("The full task: the subagent sees nothing of this conversation"),
      model: z.string().optional().describe('Model as "provider/model[#variant]" or loose words (see models)'),
      isolation: z.enum(["worktree"]).optional().describe("Run in a new git worktree so the subagent may edit files"),
      worktree: worktreeField,
      shell: shellField,
      run_in_background: z.boolean().optional().describe("Return a task_id at once instead of waiting"),
    },
  }, tool(async (a: { systemPrompt: string; task: string; model?: string; isolation?: "worktree"; worktree?: boolean; shell?: ShellMode; run_in_background?: boolean }, extra): Promise<ToolResult> => {
    const r = await ops.agent({
      ...mapAgentType(undefined, a.isolation === "worktree", a.worktree), shell: a.shell,
      prompt: `${a.systemPrompt}\n\n${a.task}`, description: firstWords(a.task), model: a.model, run_in_background: a.run_in_background,
    }, extra);
    return { content: [{ type: "text", text: r.text }], isError: failed(r) ? true : undefined };
  }));

  registerCompanions(server, ops, cfg);
}

export const cline: Shape = { id: "cline", register };
