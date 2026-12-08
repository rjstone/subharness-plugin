// The Copilot CLI / VS Code shape: task, read_agent, write_agent, list_agents, stop_agent (Copilot's own subagent tools).
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config, ShellMode } from "../config.ts";
import { EDITOR, READER, report, tool } from "../ops.ts";
import type { Ops, ToolResult } from "../ops.ts";
import { agentList, mapAgentType, registerModels, registerReadTool, started, worktreeLine, shellField, worktreeField } from "./common.ts";
import type { Shape } from "./index.ts";

const HINT = "call read_agent with this agent_id";

function register(server: McpServer, ops: Ops, cfg: Config): void {
  server.registerTool("task", {
    description:
      "Launch a subagent on an opencode model with a complete prompt (it sees nothing of this conversation). It is read-only " +
      `(${READER}) unless isolation: "worktree" is set: it then works as ${EDITOR} in a new git worktree on its own branch. ` +
      "mode sync (default) waits for the answer; background returns an agent_id to follow with read_agent.",
    inputSchema: {
      description: z.string().min(1).describe("3-5 word summary of the task"),
      prompt: z.string().min(1).describe("The full task with all context"),
      agent_type: z.string().optional().describe("explore or general-purpose (read-only); subharness-editor edits"),
      model: z.string().optional().describe('Model as "provider/model[#variant]" or loose words (see models)'),
      mode: z.enum(["sync", "background"]).optional().describe("sync (default) or background"),
      isolation: z.enum(["worktree"]).optional().describe("Run in a new git worktree so the subagent may edit files"),
      worktree: worktreeField,
      shell: shellField,
    },
  }, tool(async (a: {
    description: string; prompt: string; agent_type?: string; model?: string; mode?: "sync" | "background"; isolation?: "worktree"; worktree?: boolean; shell?: ShellMode;
  }, extra): Promise<ToolResult> => {
    const asked = a.mode === "background";
    // A sync call that outlasted the foreground limit also comes back in the background: that one says it moved.
    return started(await ops.agent({
      ...mapAgentType(a.agent_type, a.isolation === "worktree", a.worktree), shell: a.shell,
      prompt: a.prompt, description: a.description, model: a.model, run_in_background: asked,
    }, extra), HINT, (rec) => asked
      ? `Background agent started (agent_id=${rec.id}). Follow it with read_agent.${worktreeLine(rec)}`
      : report(rec, "agent_id", HINT));
  }));

  registerReadTool(server, ops, cfg, {
    name: "read_agent", idParam: "agent_id", waitParam: "wait", timeoutDefault: 30, resumeTool: "write_agent", hint: HINT,
    description: "Read an opencode subagent's status and report by agent_id. wait: true blocks until it finishes or the timeout; " +
      "otherwise it returns the current status at once.",
  });

  server.registerTool("write_agent", {
    description: "Send a follow-up message to a finished opencode subagent and run it again in the background. Follow it with read_agent.",
    inputSchema: {
      agent_id: z.string().describe("The agent_id"),
      message: z.string().min(1).describe("The follow-up message"),
    },
  }, tool(async (a: { agent_id: string; message: string }, extra): Promise<ToolResult> => {
    return started(await ops.sendMessage({ task_id: a.agent_id, message: a.message, run_in_background: true }, extra), HINT,
      (rec) => `Background agent continued (agent_id=${rec.id}). Follow it with read_agent.${worktreeLine(rec)}`);
  }));

  server.registerTool("list_agents", {
    description:
      "List opencode subagents with status and worktree (newest first) and the agent types task can use. " +
      "Only queued and running ones unless include_completed is true.",
    inputSchema: { include_completed: z.boolean().optional().describe("Also list finished agents; default false") },
  }, tool(async (a: { include_completed?: boolean }) => {
    const recs = (await ops.list()).records.filter((r) => a.include_completed || r.status === "running" || r.status === "queued");
    return agentList(recs, a.include_completed ? "No agents." : "No active agents.");
  }));

  server.registerTool("stop_agent", {
    description: "Stop a running or queued opencode subagent. Returns what it had written so far.",
    inputSchema: { agent_id: z.string().describe("The agent_id to stop") },
  }, tool(async (a: { agent_id: string }) => (await ops.stop({ task_id: a.agent_id }, "agent_id")).text));

  registerModels(server, ops, "task");
}

export const copilot: Shape = { id: "copilot", register };
