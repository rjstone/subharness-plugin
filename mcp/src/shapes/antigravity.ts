// The Google Antigravity shape: invoke_subagent, send_message and manage_subagents (its native names), plus wait and models.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config, ShellMode } from "../config.ts";
import { BackendUnavailable } from "../opencode.ts";
import { EDITOR, READER, ToolError, errorText, failed, tool } from "../ops.ts";
import type { Ops, ToolResult } from "../ops.ts";
import { mapAgentType, registerCompanions, shellField, taskLines, warned, worktreeField } from "./common.ts";
import type { Shape } from "./index.ts";

const ID_LABEL = "conversation id";
const ACTIVE = new Set(["queued", "running"]);

function text(t: string, isError?: boolean): ToolResult {
  return { content: [{ type: "text", text: t }], isError: isError ? true : undefined };
}

function reason(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function register(server: McpServer, ops: Ops, cfg: Config): void {
  server.registerTool("invoke_subagent", {
    description:
      "Start subagents on opencode models, each in the background with a complete prompt (it sees nothing of this conversation), and return " +
      `a conversation id per entry. Workspace inherit (default) is read-only (${READER}); branch works as ${EDITOR} in a new git ` +
      "worktree on its own branch. TypeName: research, self or generalist (read-only); subharness-editor edits. Follow with wait.",
    inputSchema: {
      Subagents: z.array(z.object({
        TypeName: z.string().min(1).describe("Type name of the subagent: research, self or generalist; subharness-editor edits"),
        Role: z.string().min(1).describe("A 2-5 word description of the subagent's role"),
        Prompt: z.string().min(1).describe("A clear, actionable task description for the subagent"),
        Workspace: z.enum(["inherit", "branch"]).optional().describe("inherit (default): read-only; branch: isolated git worktree so it may edit"),
        Model: z.string().optional().describe('Model as "provider/model[#variant]" or loose words (see models)'),
        Worktree: worktreeField,
        Shell: shellField,
      }).strict()).min(1).max(8).describe("Subagents to launch concurrently"),
    },
  }, tool(async (a: { Subagents: { TypeName: string; Role: string; Prompt: string; Workspace?: "inherit" | "branch"; Model?: string; Worktree?: boolean; Shell?: ShellMode }[] }, extra): Promise<ToolResult> => {
    let started = 0;
    const lines: string[] = [];
    const warnings = new Set<string>();
    for (const s of a.Subagents) {
      try {
        const r = await ops.agent({
          ...mapAgentType(s.TypeName === "self" ? READER : s.TypeName, s.Workspace === "branch", s.Worktree), shell: s.Shell,
          prompt: s.Prompt, description: s.Role, model: s.Model, run_in_background: true,
        }, extra);
        if (r.records.length !== 1) throw new ToolError(r.text);
        if (r.warning) warnings.add(r.warning);
        lines.push(`${s.TypeName}: ${ID_LABEL} ${r.records[0].id}`);
        started++;
      } catch (e) {
        // A refusal is that entry's alone; any other error (opencode unavailable) must not hide entries already started.
        if (!(e instanceof ToolError) && !(e instanceof BackendUnavailable)) console.error("subharness: invoke_subagent entry failed:", e);
        lines.push(`${s.TypeName}: ${e instanceof ToolError ? "refused" : "failed"}: ${e instanceof ToolError ? reason(e) : errorText(e)}`);
      }
    }
    return text([...warnings, ...lines].join("\n"), started === 0);
  }));

  server.registerTool("send_message", {
    description: "Send a message to an opencode subagent by conversation id and run it again in the background. Follow it with wait.",
    inputSchema: {
      Recipient: z.string().min(1).describe("Conversation id of the subagent to message"),
      Message: z.string().min(1).describe("The message to send"),
    },
  }, tool(async (a: { Recipient: string; Message: string }, extra): Promise<ToolResult> => {
    if (a.Recipient === "@children") throw new ToolError("@children is not supported: name a conversation id");
    const r = await ops.sendMessage({ task_id: a.Recipient, message: a.Message, run_in_background: true }, extra);
    if (failed(r) || r.records.length !== 1) return text(r.text, true);
    return text(warned(r, `Message sent to ${ID_LABEL} ${r.records[0].id}; it is running again. Call wait with it (wait takes it as task_id).`));
  }));

  server.registerTool("manage_subagents", {
    description:
      "Manage opencode subagents. list reports each one's conversation id and state; kill stops the named ones (ConversationIds); " +
      "kill_all stops every queued or running subagent of this server. Each stop returns what the subagent had written so far.",
    inputSchema: {
      Action: z.enum(["list", "kill", "kill_all"]).describe("list, kill or kill_all"),
      ConversationIds: z.array(z.string()).optional().describe("The conversation ids to kill (required for kill)"),
    },
  }, tool(async (a: { Action: "list" | "kill" | "kill_all"; ConversationIds?: string[] }): Promise<ToolResult> => {
    if (a.Action === "list") {
      const recs = (await ops.list()).records;
      const lines = recs.length ? taskLines(recs, ID_LABEL) : ["No subagents."];
      return text(`Subagents:\n${lines.join("\n")}\n\nAgent types: ${READER} (read-only, the default), ${EDITOR} (edits; needs Workspace: "branch").`);
    }
    if (a.Action === "kill") {
      if (!a.ConversationIds?.length) throw new ToolError("kill needs ConversationIds");
      const out: string[] = [];
      for (const id of a.ConversationIds) {
        try {
          out.push((await ops.stop({ task_id: id }, ID_LABEL)).text);
        } catch (e) {
          if (!(e instanceof ToolError)) throw e;
          out.push(`${id}: ${reason(e)}`);
        }
      }
      return text(out.join("\n\n"));
    }
    const active = (await ops.list()).records.filter((r) => ACTIVE.has(r.status) && ops.ownedHere(r));
    const out: string[] = [];
    for (const rec of active) {
      out.push((await ops.stop({ task_id: rec.id }, ID_LABEL)).text);
    }
    return text(out.length ? out.join("\n\n") : "No running subagents.");
  }));

  registerCompanions(server, ops, cfg, {}, ["wait", "models"]);
}

export const antigravity: Shape = { id: "antigravity", register };
