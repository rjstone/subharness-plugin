// The Augment Auggie shape: agent, get-subagent-result, steer-subagent, plus stop, list and models.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config, ShellMode } from "../config.ts";
import { EDITOR, READER, tool } from "../ops.ts";
import type { OpResult, Ops, ToolResult } from "../ops.ts";
import type { TaskRecord } from "../registry.ts";
import { checkResume, mapAgentType, registerAgentIdCompanions, registerReadTool, started as startedIn, worktreeLine, shellField, worktreeField } from "./common.ts";
import type { Shape } from "./index.ts";

const HINT = "call get-subagent-result with this agent_id";

const started = (r: OpResult, text?: (rec: TaskRecord) => string): ToolResult => startedIn(r, HINT, text ?? ((rec) =>
  `Agent started in background.\nAgent ID: ${rec.id}\nType: ${rec.agent}\nDescription: ${rec.description}${worktreeLine(rec)}\n\n` +
  "Use get-subagent-result to retrieve full results, or steer-subagent to send it messages."));

function register(server: McpServer, ops: Ops, cfg: Config): void {
  server.registerTool("agent", {
    description:
      "Launch a subagent on an opencode model with a complete prompt (it sees nothing of this conversation). plan and explore " +
      `are read-only (${READER}); general-purpose with isolation: "worktree" works as ${EDITOR} in a new git worktree on its own ` +
      "branch. run_in_background returns an agent ID to follow with get-subagent-result. resume continues an earlier agent.",
    inputSchema: {
      prompt: z.string().min(1).describe("The task for the agent to perform"),
      description: z.string().min(1).describe("A short (3-5 word) description of the task"),
      subagent_type: z.string().min(1).describe("explore, plan or general-purpose (read-only); subharness-editor edits"),
      model: z.string().optional().describe('Model as "provider/model[#variant]" or loose words (see models)'),
      run_in_background: z.boolean().optional().describe("Run in the background and return the agent ID at once"),
      resume: z.string().optional().describe("An agent ID to continue; prompt becomes its next message"),
      isolation: z.enum(["worktree"]).optional().describe("Run in a new git worktree so the agent may edit files"),
      worktree: worktreeField,
      shell: shellField,
    },
  }, tool(async (a: {
    prompt: string; description: string; subagent_type: string; model?: string; run_in_background?: boolean;
    resume?: string; isolation?: "worktree"; worktree?: boolean; shell?: ShellMode;
  }, extra): Promise<ToolResult> => {
    if (a.resume) {
      await checkResume(ops, a.resume, a.subagent_type === "plan" ? "explore" : a.subagent_type, a.isolation, a.model, { worktree: a.worktree, shell: a.shell });
      return started(await ops.sendMessage({ task_id: a.resume, message: a.prompt, run_in_background: a.run_in_background }, extra));
    }
    return started(await ops.agent({
      ...mapAgentType(a.subagent_type === "plan" ? "explore" : a.subagent_type, a.isolation === "worktree", a.worktree), shell: a.shell,
      prompt: a.prompt, description: a.description, model: a.model, run_in_background: a.run_in_background,
    }, extra));
  }));

  registerReadTool(server, ops, cfg, {
    name: "get-subagent-result", idParam: "agent_id", waitParam: "wait", timeoutDefault: 30, resumeTool: "steer-subagent", hint: HINT,
    zeroMeansNow: true,
    description: "Read an opencode subagent's status and report by agent ID. wait: true blocks until it finishes or the timeout; " +
      "otherwise it returns the current status at once.",
  });

  server.registerTool("steer-subagent", {
    description: "Send a message to a finished opencode subagent and run it again in the background. Follow it with get-subagent-result.",
    inputSchema: {
      agent_id: z.string().describe("The agent ID"),
      message: z.string().min(1).describe("The message to send"),
    },
  }, tool(async (a: { agent_id: string; message: string }, extra): Promise<ToolResult> => {
    return started(await ops.sendMessage({ task_id: a.agent_id, message: a.message, run_in_background: true }, extra),
      (rec) => `Message sent to agent ${rec.id}; it is running again. Use get-subagent-result.${worktreeLine(rec)}`);
  }));

  registerAgentIdCompanions(server, ops, "agent");
}

export const augment: Shape = { id: "augment", register };
