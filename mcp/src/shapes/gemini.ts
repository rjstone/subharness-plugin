// The Gemini CLI shape: invoke_agent, plus the companions Gemini CLI lacks.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config, ShellMode } from "../config.ts";
import { EDITOR, READER, failed, tool } from "../ops.ts";
import type { Ops, ToolResult } from "../ops.ts";
import { firstWords, mapAgentType, registerCompanions, shellField, worktreeField } from "./common.ts";
import type { Shape } from "./index.ts";

function register(server: McpServer, ops: Ops, cfg: Config): void {
  server.registerTool("invoke_agent", {
    description:
      "Run a subagent on an opencode model and return its result. By default it is read-only " +
      `(${READER}): it reads, searches and answers. Set isolation: "worktree" to let it change files as ${EDITOR} in a new ` +
      "git worktree on its own branch; your working tree is never touched. A call that outlasts the foreground limit " +
      "moves to the background and returns a task_id for wait.",
    inputSchema: {
      agent_name: z.string().min(1).describe("The agent to run, e.g. codebase_investigator or generalist"),
      prompt: z.string().min(1).describe("The full task: the subagent sees nothing of this conversation"),
      model: z.string().optional().describe('Model as "provider/model[#variant]" or loose words (see models)'),
      isolation: z.enum(["worktree"]).optional().describe("Run in a new git worktree so the subagent may edit files"),
      worktree: worktreeField,
      shell: shellField,
      run_in_background: z.boolean().optional().describe("Return a task_id at once instead of waiting"),
    },
  }, tool(async (a: { agent_name: string; prompt: string; model?: string; isolation?: "worktree"; worktree?: boolean; shell?: ShellMode; run_in_background?: boolean }, extra): Promise<ToolResult> => {
    const r = await ops.agent({
      ...mapAgentType(a.agent_name, a.isolation === "worktree", a.worktree), shell: a.shell,
      prompt: a.prompt, description: firstWords(a.prompt), model: a.model, run_in_background: a.run_in_background,
    }, extra);
    const isError = failed(r) ? true : undefined;
    if (r.background || r.records.length !== 1) return { content: [{ type: "text", text: r.text }], isError };
    const text = `Subagent '${a.agent_name}' finished.\nTermination Reason: ${r.records[0].status}\nResult:\n${r.text}`;
    return { content: [{ type: "text", text }], isError };
  }));

  registerCompanions(server, ops, cfg);
}

export const gemini: Shape = { id: "gemini", register };
