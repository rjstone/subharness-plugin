// The Augment Auggie shape: agent, get-subagent-result, steer-subagent, plus stop, list and models.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config } from "../config.ts";
import { EDITOR, READER, failed, report, tool } from "../ops.ts";
import type { OpResult, Ops, ToolResult } from "../ops.ts";
import { checkResume, mapAgentType, registerAgentIdCompanions, resumeNote, warned, worktreeLine } from "./common.ts";
import type { Shape } from "./index.ts";

const DEFAULT_WAIT_S = 30;
const MAX_WAIT_S = 300;
const NOW_S = 0.001;
const HINT = "call get-subagent-result with this agent_id";

function started(r: OpResult): ToolResult {
  const rec = r.records[0];
  if (r.records.length !== 1) return { content: [{ type: "text", text: r.text }], isError: true };
  if (r.background) {
    const text = `Agent started in background.\nAgent ID: ${rec.id}\nType: ${rec.agent}\nDescription: ${rec.description}${worktreeLine(rec)}\n\n` +
      "Use get-subagent-result to retrieve full results, or steer-subagent to send it messages.";
    return { content: [{ type: "text", text: warned(r, text) }] };
  }
  return { content: [{ type: "text", text: warned(r, report(rec, "agent_id", HINT)) }], isError: failed(r) ? true : undefined };
}

function register(server: McpServer, ops: Ops, _cfg: Config): void {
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
    },
  }, tool(async (a: {
    prompt: string; description: string; subagent_type: string; model?: string; run_in_background?: boolean;
    resume?: string; isolation?: "worktree";
  }, extra): Promise<ToolResult> => {
    if (a.resume) {
      await checkResume(ops, a.resume, a.subagent_type === "plan" ? "explore" : a.subagent_type, a.isolation, a.model);
      return started(await ops.sendMessage({ task_id: a.resume, message: a.prompt, run_in_background: a.run_in_background }, extra));
    }
    return started(await ops.agent({
      ...mapAgentType(a.subagent_type === "plan" ? "explore" : a.subagent_type, a.isolation === "worktree"),
      prompt: a.prompt, description: a.description, model: a.model, run_in_background: a.run_in_background,
    }, extra));
  }));

  server.registerTool("get-subagent-result", {
    description:
      "Read an opencode subagent's status and report by agent ID. wait: true blocks until it finishes or the timeout; " +
      "otherwise it returns the current status at once.",
    inputSchema: {
      agent_id: z.string().describe("The agent ID from agent"),
      wait: z.boolean().optional().describe("Wait for completion; default false returns current status"),
      timeout: z.number().min(0).optional().describe(`Wait timeout in seconds (default ${DEFAULT_WAIT_S}, max ${MAX_WAIT_S}; 0 = status now)`),
    },
  }, tool(async (a: { agent_id: string; wait?: boolean; timeout?: number }, extra): Promise<ToolResult> => {
    const asked = a.wait ? Math.min(a.timeout ?? DEFAULT_WAIT_S, MAX_WAIT_S) : 0;
    const r = await ops.wait({ task_id: a.agent_id, timeout_seconds: asked > 0 ? asked : NOW_S }, extra);
    if (r.records.length !== 1) return { content: [{ type: "text", text: r.text }], isError: true };
    const rec = r.records[0];
    const note = r.notes[rec.id] && resumeNote(r.notes[rec.id], "steer-subagent");
    return { content: [{ type: "text", text: `${note ? `${note}\n\n` : ""}${report(rec, "agent_id", HINT)}` }] };
  }));

  server.registerTool("steer-subagent", {
    description: "Send a message to a finished opencode subagent and run it again in the background. Follow it with get-subagent-result.",
    inputSchema: {
      agent_id: z.string().describe("The agent ID"),
      message: z.string().min(1).describe("The message to send"),
    },
  }, tool(async (a: { agent_id: string; message: string }, extra): Promise<ToolResult> => {
    const r = await ops.sendMessage({ task_id: a.agent_id, message: a.message, run_in_background: true }, extra);
    const text = r.records.length === 1 ? report(r.records[0], "agent_id", HINT) : r.text;
    return { content: [{ type: "text", text }], isError: failed(r) ? true : undefined };
  }));

  registerAgentIdCompanions(server, ops, "agent");
}

export const augment: Shape = { id: "augment", register };
