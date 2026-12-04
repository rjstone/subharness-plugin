// The Devin shape: run_subagent, read_subagent, plus stop, list and models.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config } from "../config.ts";
import { EDITOR, READER, failed, report, tool } from "../ops.ts";
import type { OpResult, Ops, ToolResult } from "../ops.ts";
import { checkResume, mapAgentType, registerAgentIdCompanions, resumeNote, warned, worktreeLine } from "./common.ts";
import type { Shape } from "./index.ts";

const DEFAULT_WAIT_S = 30;
const MAX_WAIT_S = 600;
const NOW_S = 0.001;
const HINT = "call read_subagent with this agent_id";

function started(r: OpResult): ToolResult {
  if (r.records.length !== 1) return { content: [{ type: "text", text: r.text }], isError: true };
  const rec = r.records[0];
  if (r.background) {
    return { content: [{ type: "text", text: warned(r, `Background subagent started (agent_id=${rec.id}).${worktreeLine(rec)}`) }] };
  }
  return { content: [{ type: "text", text: warned(r, report(rec, "agent_id", HINT)) }], isError: failed(r) ? true : undefined };
}

function register(server: McpServer, ops: Ops, _cfg: Config): void {
  server.registerTool("run_subagent", {
    description:
      "Run a subagent on an opencode model with a complete prompt (it sees nothing of this conversation). subagent_explore " +
      `is read-only (${READER}); with isolation: "worktree" it works as ${EDITOR} in a new git worktree on its own branch. ` +
      "is_background returns an agent_id to follow with read_subagent. resume continues an earlier subagent.",
    inputSchema: {
      title: z.string().min(1).describe("A short, human-readable title for this subagent"),
      prompt: z.string().min(1).describe("The task or prompt, specific and detailed (with resume, the next message)"),
      profile: z.string().optional().describe("subagent_explore or subagent_general (read-only); subharness-editor edits"),
      is_background: z.boolean().optional().describe("Run in the background and return the agent_id at once"),
      resume: z.string().optional().describe("An agent_id to continue instead of starting a new subagent"),
      model: z.string().optional().describe('Model as "provider/model[#variant]" or loose words (see models)'),
      isolation: z.enum(["worktree"]).optional().describe("Run in a new git worktree so the subagent may edit files"),
    },
  }, tool(async (a: {
    title: string; prompt: string; profile?: string; is_background?: boolean; resume?: string; model?: string; isolation?: "worktree";
  }, extra): Promise<ToolResult> => {
    if (a.resume) {
      await checkResume(ops, a.resume, a.profile, a.isolation, a.model);
      return started(await ops.sendMessage({ task_id: a.resume, message: a.prompt, run_in_background: a.is_background }, extra));
    }
    return started(await ops.agent({
      ...mapAgentType(a.profile, a.isolation === "worktree"),
      prompt: a.prompt, description: a.title, model: a.model, run_in_background: a.is_background,
    }, extra));
  }));

  server.registerTool("read_subagent", {
    description:
      "Read an opencode subagent's status and report by agent_id. block: true waits until it finishes or the timeout; " +
      "otherwise it returns the current status at once.",
    inputSchema: {
      agent_id: z.string().describe("The agent_id from run_subagent"),
      block: z.boolean().optional().describe("Block until the subagent finishes or the timeout expires; default false"),
      timeout: z.number().positive().optional().describe(`Seconds to block (default ${DEFAULT_WAIT_S}, max ${MAX_WAIT_S})`),
    },
  }, tool(async (a: { agent_id: string; block?: boolean; timeout?: number }, extra): Promise<ToolResult> => {
    const seconds = a.block ? Math.min(a.timeout ?? DEFAULT_WAIT_S, MAX_WAIT_S) : NOW_S;
    const r = await ops.wait({ task_id: a.agent_id, timeout_seconds: seconds }, extra);
    if (r.records.length !== 1) return { content: [{ type: "text", text: r.text }], isError: true };
    const rec = r.records[0];
    const note = r.notes[rec.id] && resumeNote(r.notes[rec.id], "run_subagent with resume");
    return { content: [{ type: "text", text: `${note ? `${note}\n\n` : ""}${report(rec, "agent_id", HINT)}` }] };
  }));

  registerAgentIdCompanions(server, ops, "run_subagent");
}

export const devin: Shape = { id: "devin", register };
