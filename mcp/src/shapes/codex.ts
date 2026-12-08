// The Codex shape: spawn_agent, send_input, wait_agent, close_agent and list_agents (Codex's multi_agent_v1 names).
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config, ShellMode } from "../config.ts";
import { EDITOR, READER, failed, report, tool } from "../ops.ts";
import type { Ops, ToolResult } from "../ops.ts";
import { agentList, firstWords, mapAgentType, refuseNative, registerModels, resumeNote, unsupported, shellField, worktreeField } from "./common.ts";
import type { Shape } from "./index.ts";

const DEFAULT_WAIT_MS = 30_000;

function text(t: string, isError?: boolean): ToolResult {
  return { content: [{ type: "text", text: t }], isError: isError ? true : undefined };
}

function register(server: McpServer, ops: Ops, cfg: Config): void {
  server.registerTool("spawn_agent", {
    description:
      "Start a subagent on an opencode model in the background and return its agent_id. It is read-only " +
      `(${READER}) unless isolation: "worktree" is set: it then works as ${EDITOR} in a new git worktree on its own branch. ` +
      "Follow it with wait_agent.",
    inputSchema: {
      message: z.string().min(1).describe("The full task: the subagent sees nothing of this conversation"),
      agent_type: z.string().optional().describe("explore or default (read-only); subharness-editor edits"),
      model: z.string().optional().describe('Model as "provider/model[#variant]" or loose words (see models)'),
      isolation: z.enum(["worktree"]).optional().describe("Run in a new git worktree so the subagent may edit files"),
      worktree: worktreeField,
      shell: shellField,
      fork_context: unsupported("Fork this conversation into the subagent"),
      reasoning_effort: unsupported("Reasoning effort"),
      items: unsupported("Structured input items"),
    },
  }, tool(async (a: { message: string; agent_type?: string; model?: string; isolation?: "worktree"; worktree?: boolean; shell?: ShellMode } & Record<string, unknown>, extra): Promise<ToolResult> => {
    refuseNative(a, ["fork_context", "reasoning_effort", "items"]);
    const r = await ops.agent({
      ...mapAgentType(a.agent_type, a.isolation === "worktree", a.worktree), shell: a.shell,
      prompt: a.message, description: firstWords(a.message), model: a.model, run_in_background: true,
    }, extra);
    if (failed(r) || r.records.length !== 1) return text(r.text, true);
    return text(JSON.stringify({ agent_id: r.records[0].id, nickname: r.records[0].description,
      ...(r.records[0].worktree ? { worktree: r.records[0].worktree.path } : {}), ...(r.warning ? { warning: r.warning } : {}) }));
  }));

  server.registerTool("send_input", {
    description: "Send a follow-up message to a finished opencode subagent and run it again in the background. Follow it with wait_agent.",
    inputSchema: {
      target: z.string().describe("The agent_id"),
      message: z.string().min(1).describe("The follow-up message"),
      interrupt: unsupported("Interrupt the running agent"),
      items: unsupported("Structured input items"),
    },
  }, tool(async (a: { target: string; message: string } & Record<string, unknown>, extra): Promise<ToolResult> => {
    refuseNative(a, ["interrupt", "items"]);
    const r = await ops.sendMessage({ task_id: a.target, message: a.message, run_in_background: true }, extra);
    if (failed(r)) return text(r.text, true);
    return text(JSON.stringify({ agent_id: r.records[0]?.id ?? a.target, ...(r.warning ? { warning: r.warning } : {}) }));
  }));

  server.registerTool("wait_agent", {
    description:
      `Wait for opencode subagents and return their status and the reports of those that finished. Waits at most ${cfg.foregroundSeconds} s; ` +
      "timed_out true means one is still running: call again.",
    inputSchema: {
      targets: z.array(z.string()).min(1).describe("The agent_ids to wait for"),
      timeout_ms: z.number().positive().optional().describe(`Default ${DEFAULT_WAIT_MS}`),
    },
  }, tool(async (a: { targets: string[]; timeout_ms?: number }, extra): Promise<ToolResult> => {
    const r = await ops.wait({ task_id: a.targets, timeout_seconds: (a.timeout_ms ?? DEFAULT_WAIT_MS) / 1000 }, extra);
    const status: Record<string, string> = {};
    for (const rec of r.records) status[rec.id] = rec.status;
    const timedOut = r.records.some((rec) => rec.status === "running" || rec.status === "queued");
    const reports = r.records
      .filter((rec) => rec.status !== "running" && rec.status !== "queued")
      .map((rec) => {
        const note = r.notes[rec.id] && resumeNote(r.notes[rec.id], "send_input");
        return `${rec.description}\n${note ? `${note}\n\n` : ""}${report(rec, "agent_id", "call wait_agent with this agent_id")}`;
      });
    return text([JSON.stringify({ status, timed_out: timedOut }), ...reports].join("\n\n"));
  }));

  server.registerTool("close_agent", {
    description: "Stop a running or queued opencode subagent. Returns what it had written so far.",
    inputSchema: { target: z.string().describe("The agent_id to stop") },
  }, tool(async (a: { target: string }) => (await ops.stop({ task_id: a.target }, "agent_id")).text));

  server.registerTool("list_agents", {
    description: "List opencode subagents (newest first, with status and worktree) and the two agent types spawn_agent can use.",
    inputSchema: {},
  }, tool(async () => agentList((await ops.list()).records, "No agents.")));

  registerModels(server, ops, "spawn_agent");
}

export const codex: Shape = { id: "codex", register };
