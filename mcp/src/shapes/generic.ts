// The generic shape: subharness's own six tools (agent, send_message, wait, stop, list, models).
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config } from "../config.ts";
import { EDITOR, READER, ToolError, failed, tool } from "../ops.ts";
import type { AgentArgs, OpResult, Ops, ToolResult } from "../ops.ts";
import { registerModels, shellField, worktreeField } from "./common.ts";
import type { Shape } from "./index.ts";

/** The report as a result; a foreground run that failed is an error. */
const result = (r: OpResult): ToolResult => ({ content: [{ type: "text", text: r.text }], isError: failed(r) ? true : undefined });

function register(server: McpServer, ops: Ops, cfg: Config): void {
  server.registerTool("agent", {
    description:
      "Start a subagent on an opencode model to do a task and return its report. By default it is read-only " +
      `(${READER}): it reads, searches and answers but cannot change files. To let it change files set ` +
      `role: "editor": it then works as ${EDITOR}, in a new git worktree on its own branch (worktree: true) or in the ` +
      "project directory (worktree: false), and the report lists the changed files. Calls that take longer than the " +
      "foreground limit move to the background and return a task_id for wait.",
    inputSchema: {
      prompt: z.string().min(1).describe("The full task: the subagent sees nothing of this conversation"),
      description: z.string().min(1).describe("A short (3-5 word) description of the task"),
      role: z.enum(["reader", "editor"]).optional().describe(`reader (default, read-only, ${READER}) or editor (${EDITOR}; needs worktree true or false)`),
      subagent_type: z.string().optional().describe(`Alias of role: ${READER} or ${EDITOR}`),
      model: z.string().optional().describe('Model as "provider/model[#variant]" or loose words such as "opus 5.5" (see models)'),
      run_in_background: z.boolean().optional().describe("Return a task_id at once instead of waiting"),
      worktree: worktreeField,
      shell: shellField,
      cwd: z.string().optional().describe("Project directory (default: the client's first root, else the server's directory)"),
      max_turns: z.number().int().positive().optional().describe("Stop after this many model steps"),
    },
  }, tool(async ({ role, ...a }: AgentArgs & { role?: "reader" | "editor" }, extra) => {
    if (role !== undefined) {
      const wanted = role === "editor" ? EDITOR : READER;
      if (a.subagent_type !== undefined && a.subagent_type !== wanted) {
        throw new ToolError(`role ${role} and subagent_type ${a.subagent_type} disagree; give one`);
      }
      a.subagent_type = wanted;
    }
    return result(await ops.agent(a, extra));
  }));

  server.registerTool("send_message", {
    description:
      "Send a follow-up message to a finished, stopped or interrupted task: the same subagent session continues " +
      "with its earlier context. Also accepts an opencode session id this server has not seen (taken over read-only).",
    inputSchema: {
      task_id: z.string().describe("The task_id of an earlier agent call"),
      message: z.string().min(1).describe("What the subagent should do next"),
      run_in_background: z.boolean().optional().describe("Return at once instead of waiting"),
    },
  }, tool(async (a: { task_id: string; message: string; run_in_background?: boolean }, extra) => result(await ops.sendMessage(a, extra))));

  server.registerTool("wait", {
    description:
      `Wait for one or more opencode subagent tasks and return their reports. Waits at most ${cfg.foregroundSeconds} s; a task still ` +
      "running then shows status running: call wait again.",
    inputSchema: {
      task_id: z.union([z.string(), z.array(z.string()).min(1)]).describe("A task_id or a list of them"),
      timeout_seconds: z.number().positive().optional().describe(`At most ${cfg.foregroundSeconds}`),
    },
  }, tool(async (a: { task_id: string | string[]; timeout_seconds?: number }, extra) => (await ops.wait(a, extra)).text));

  server.registerTool("stop", {
    description: "Stop a running or queued opencode subagent task. Returns what it had written so far.",
    inputSchema: { task_id: z.string().describe("The task_id to stop") },
  }, tool(async (a: { task_id: string }) => (await ops.stop(a)).text));

  server.registerTool("list", {
    description: "List opencode subagent tasks (newest first, with status and worktree) and the two agent types agent can use.",
    inputSchema: {},
  }, tool(async () => (await ops.list()).text));

  registerModels(server, ops, "agent");
}

export const generic: Shape = { id: "generic", register };
