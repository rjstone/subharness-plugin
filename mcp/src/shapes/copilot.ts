// The Copilot CLI / VS Code shape: task, read_agent, write_agent, list_agents, stop_agent (Copilot's own subagent tools).
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config } from "../config.ts";
import { EDITOR, READER, failed, report, statusLine, tool } from "../ops.ts";
import type { Ops, ToolResult } from "../ops.ts";
import { mapAgentType, resumeNote, taskLines } from "./common.ts";
import type { Shape } from "./index.ts";

const DEFAULT_WAIT_S = 30;
const MAX_WAIT_S = 180;
const NOW_S = 0.001;
const HINT = "call read_agent with this agent_id";

function register(server: McpServer, ops: Ops, _cfg: Config): void {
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
    },
  }, tool(async (a: {
    description: string; prompt: string; agent_type?: string; model?: string; mode?: "sync" | "background"; isolation?: "worktree";
  }, extra): Promise<ToolResult> => {
    const background = a.mode === "background";
    const r = await ops.agent({
      ...mapAgentType(a.agent_type, a.isolation === "worktree"),
      prompt: a.prompt, description: a.description, model: a.model, run_in_background: background,
    }, extra);
    const text = r.records.length === 1 ? report(r.records[0], "agent_id", HINT) : r.text;
    return { content: [{ type: "text", text }], isError: failed(r) || r.records.length !== 1 ? true : undefined };
  }));

  server.registerTool("read_agent", {
    description:
      "Read an opencode subagent's status and report by agent_id. wait: true blocks until it finishes or the timeout; " +
      "otherwise it returns the current status at once.",
    inputSchema: {
      agent_id: z.string().describe("The agent_id from task"),
      wait: z.boolean().optional().describe("Wait for completion; default false returns current status"),
      timeout: z.number().positive().optional().describe(`Wait timeout in seconds (default ${DEFAULT_WAIT_S}, max ${MAX_WAIT_S})`),
    },
  }, tool(async (a: { agent_id: string; wait?: boolean; timeout?: number }, extra): Promise<ToolResult> => {
    const seconds = a.wait ? Math.min(a.timeout ?? DEFAULT_WAIT_S, MAX_WAIT_S) : NOW_S;
    const r = await ops.wait({ task_id: a.agent_id, timeout_seconds: seconds }, extra);
    if (r.records.length !== 1) return { content: [{ type: "text", text: r.text }], isError: true };
    const rec = r.records[0];
    const note = r.notes[rec.id] && resumeNote(r.notes[rec.id], "write_agent");
    return { content: [{ type: "text", text: `${note ? `${note}\n\n` : ""}${report(rec, "agent_id", HINT)}` }] };
  }));

  server.registerTool("write_agent", {
    description: "Send a follow-up message to a finished opencode subagent and run it again in the background. Follow it with read_agent.",
    inputSchema: {
      agent_id: z.string().describe("The agent_id"),
      message: z.string().min(1).describe("The follow-up message"),
    },
  }, tool(async (a: { agent_id: string; message: string }, extra): Promise<ToolResult> => {
    const r = await ops.sendMessage({ task_id: a.agent_id, message: a.message, run_in_background: true }, extra);
    const text = r.records.length === 1 ? report(r.records[0], "agent_id", HINT) : r.text;
    return { content: [{ type: "text", text }], isError: failed(r) ? true : undefined };
  }));

  server.registerTool("list_agents", {
    description:
      "List opencode subagents with status and worktree (newest first) and the agent types task can use. " +
      "Only queued and running ones unless include_completed is true.",
    inputSchema: { include_completed: z.boolean().optional().describe("Also list finished agents; default false") },
  }, tool(async (a: { include_completed?: boolean }) => {
    const recs = (await ops.list()).records.filter((r) => a.include_completed || r.status === "running" || r.status === "queued");
    const lines = recs.length ? taskLines(recs, "agent_id") : [a.include_completed ? "No agents." : "No active agents."];
    return `Agents:\n${lines.join("\n")}\n\nAgent types: ${READER} (read-only, the default), ${EDITOR} (edits; needs isolation: "worktree").`;
  }));

  server.registerTool("stop_agent", {
    description: "Stop a running or queued opencode subagent. Returns what it had written so far.",
    inputSchema: { agent_id: z.string().describe("The agent_id to stop") },
  }, tool(async (a: { agent_id: string }) => {
    const r = await ops.stop({ task_id: a.agent_id });
    return r.records.length === 1 ? r.text.replace(statusLine(r.records[0]), statusLine(r.records[0], "agent_id")) : r.text;
  }));

  server.registerTool("models", {
    description: "List the models opencode can use, as provider/model ids for the model argument of task.",
    inputSchema: { filter: z.string().optional().describe("Only models whose id or name contains every word of this") },
  }, tool(async (a: { filter?: string }) => (await ops.models(a)).text));
}

export const copilot: Shape = { id: "copilot", register };
