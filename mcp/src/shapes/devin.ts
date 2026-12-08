// The Devin shape: run_subagent, read_subagent, plus stop, list and models.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config, ShellMode } from "../config.ts";
import { EDITOR, READER, tool } from "../ops.ts";
import type { OpResult, Ops, ToolResult } from "../ops.ts";
import { checkResume, mapAgentType, registerAgentIdCompanions, registerReadTool, started as startedIn, worktreeLine, shellField, worktreeField } from "./common.ts";
import type { Shape } from "./index.ts";

const HINT = "call read_subagent with this agent_id";

const started = (r: OpResult): ToolResult =>
  startedIn(r, HINT, (rec) => `Background subagent started (agent_id=${rec.id}).${worktreeLine(rec)}`);

function register(server: McpServer, ops: Ops, cfg: Config): void {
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
      worktree: worktreeField,
      shell: shellField,
    },
  }, tool(async (a: {
    title: string; prompt: string; profile?: string; is_background?: boolean; resume?: string; model?: string; isolation?: "worktree"; worktree?: boolean; shell?: ShellMode;
  }, extra): Promise<ToolResult> => {
    if (a.resume) {
      await checkResume(ops, a.resume, a.profile, a.isolation, a.model, { worktree: a.worktree, shell: a.shell });
      return started(await ops.sendMessage({ task_id: a.resume, message: a.prompt, run_in_background: a.is_background }, extra));
    }
    return started(await ops.agent({
      ...mapAgentType(a.profile, a.isolation === "worktree", a.worktree), shell: a.shell,
      prompt: a.prompt, description: a.title, model: a.model, run_in_background: a.is_background,
    }, extra));
  }));

  registerReadTool(server, ops, cfg, {
    name: "read_subagent", idParam: "agent_id", waitParam: "block", timeoutDefault: 30, resumeTool: "run_subagent with resume", hint: HINT,
    description: "Read an opencode subagent's status and report by agent_id. block: true waits until it finishes or the timeout; " +
      "otherwise it returns the current status at once.",
  });

  registerAgentIdCompanions(server, ops, "run_subagent");
}

export const devin: Shape = { id: "devin", register };
