// The core operations behind the MCP tools (agent, send_message, wait, stop, list, models), independent of the
// names and parameters a tool shape gives them.
import { randomBytes } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { ServerNotification, ServerRequest } from "@modelcontextprotocol/sdk/types.js";
import type { Backend } from "./backend.ts";
import type { Config, ShellMode } from "./config.ts";
import type { Limiter } from "./limiter.ts";
import { sessionRules } from "./agents.ts";
import { configReport } from "./configop.ts";
import { resolveModel } from "./models.ts";
import { applyPluginState, hostSandboxStatus, worktreeGitPaths } from "./sandbox.ts";
import type { SandboxStatus } from "./sandbox.ts";
import { BackendUnavailable } from "./opencode.ts";
import { broadDirProblem, resolveProjectDir } from "./project.ts";
import type { TaskRecord, TaskRegistry } from "./registry.ts";
import { bounded, checkInterruptedWorktrees, runTask } from "./runner.ts";
import { createWorktree, isGitWorkTree, isSubharnessWorktreePath, outwardSymlinks, projectOutwardSymlinks, removeWorktree } from "./worktree.ts";
import type { Worktree } from "./worktree.ts";

export interface ToolDeps {
  cfg: Config;
  backend: Backend;
  registry: TaskRegistry;
  limiter: Limiter;
  processCwd: string;
  /** Interval of progress notifications during foreground calls (default 10 s). */
  progressMs?: number;
  /** How long stop waits for a run to settle before giving up on it (default 10 s). */
  stopGraceMs?: number;
  /** The environment the `config` report reads (default process.env). */
  env?: NodeJS.ProcessEnv;
  /** The server script's path, for the `auth` command `config` prints (default process.argv[1]). */
  argv1?: string;
  /** Whether the OS sandbox can work here (default: probed once per process). */
  sandboxStatus?: () => SandboxStatus;
}

/** A run in this process. Once `detached` (stop gave up on it), it no longer writes the task's record. */
interface Run {
  promise: Promise<TaskRecord>;
  ac: AbortController;
  detached: boolean;
  /** Frees the run's limiter slot (once; set when the run gets its slot). */
  release?: () => void;
}

export const READER = "subharness-reader";
export const EDITOR = "subharness-editor";
const PLUGIN_AGENTS = [READER, EDITOR];
const TASK_ID = /^[A-Za-z0-9_-]+$/;
const MODEL_GRACE_MS = 3_000;
const REMOTE_POLL_MS = 1_000;
const WAIT_HINT = "call wait with this task_id";
const BACKGROUND_TEXT = `Moved to the background; ${WAIT_HINT}.`;

export class ToolError extends Error {}

export type Extra = RequestHandlerExtra<ServerRequest, ServerNotification>;

/** A tool call's MCP result. */
export type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

export interface AgentArgs {
  prompt: string; description: string; subagent_type?: string; model?: string; run_in_background?: boolean;
  /** Editors: true = a new git worktree, false = work in cwd. Ignored for readers. */
  worktree?: boolean;
  /** Editors' shell mode (default: sandbox on the private server, none elsewhere). Ignored for readers. */
  shell?: ShellMode;
  cwd?: string; max_turns?: number;
}

const NOT_OURS = "this opencode server is not subharness's own private server";

/**
 * The shell mode an editor gets: `requested`, or the default (sandbox on the private server, none on a shared or URL
 * server, which subharness uses as the user configured it). Throws a ToolError for a mode the server or the
 * settings don't allow; `note` is a line for the result when the default was chosen for a reason worth saying.
 */
export function resolveShell(requested: ShellMode | undefined, kind: "private" | "shared" | "url", cfg: Config): { mode: ShellMode; note?: string } {
  let note: string | undefined;
  let mode = requested;
  if (mode === undefined) {
    if (kind === "private") mode = cfg.shellModes.includes("sandbox") ? "sandbox" : "none";
    else {
      mode = "none";
      note = `Shell: none (the default here): ${NOT_OURS}, so subharness can't add its sandbox and uses the server as you configured it.`;
    }
  }
  if (mode === "sandbox" && kind !== "private") {
    throw new ToolError(`shell: "sandbox" is not available: ${NOT_OURS}, so the sandbox can't be added to it; subharness uses it as you configured it. Use shell "none", "allowlist" or "unsandboxed"`);
  }
  if (mode === "unsandboxed" && kind === "private") {
    throw new ToolError(`shell: "unsandboxed" is refused: subharness's private opencode server is always sandboxed; use shell "sandbox" or "allowlist"`);
  }
  if (!cfg.shellModes.includes(mode)) {
    throw new ToolError(`shell: "${mode}" is not allowed by SUBHARNESS_SHELL_MODES (allowed: ${cfg.shellModes.join(", ")})`);
  }
  if (mode === "allowlist" && !cfg.shellAllow.length) {
    throw new ToolError(`shell: "allowlist" needs SUBHARNESS_SHELL_ALLOW (a comma list of shell command patterns), which is empty`);
  }
  return note ? { mode, note } : { mode };
}

/** The git paths a worktree's shell must write, for the sandbox (gitDir is `<common>/worktrees/<id>`). */
function sandboxPaths(wt: { gitDir?: string; commonDir?: string }): string[] | undefined {
  if (!wt.gitDir) return undefined;
  return worktreeGitPaths(wt.commonDir ?? dirname(dirname(wt.gitDir)), basename(wt.gitDir));
}

/** `text` is the report the generic tools return; `background` is true when the call returned before the task finished. */
/** `notes` maps a task id to a tool-neutral remark about it (wait: adopted or orphaned tasks); shapes print it in their own words. */
/** `warning` is a remark about the project (tracked symlinks leading outside it) that every shape must show. */
export interface OpResult { text: string; records: TaskRecord[]; background: boolean; notes: Record<string, string>; warning?: string }

export interface Ops {
  agent(a: AgentArgs, extra: Extra): Promise<OpResult>;
  sendMessage(a: { task_id: string; message: string; run_in_background?: boolean }, extra: Extra): Promise<OpResult>;
  wait(a: { task_id: string | string[]; timeout_seconds?: number }, extra: Extra): Promise<OpResult>;
  stop(a: { task_id: string }, idLabel?: string): Promise<OpResult>;
  list(): Promise<OpResult>;
  /** False when the task is owned by another live window's server (its runs can't be touched from here). */
  ownedHere(rec: TaskRecord): boolean;
  models(a: { filter?: string }): Promise<OpResult>;
  /** Read-only report of the configuration the server sees; see configop.ts. */
  config(a: { provider?: string; all?: boolean }): Promise<OpResult>;
}

/** An error's message, with the opencode install hint when the backend is unavailable. */
export function errorText(e: unknown): string {
  let msg = e instanceof Error ? e.message : String(e);
  if (e instanceof BackendUnavailable && !msg.includes("SUBHARNESS_OPENCODE_BIN") && !msg.includes("SUBHARNESS_HTTP_TIMEOUT_MS")) {
    msg += ". Check that opencode v2 is installed: set SUBHARNESS_OPENCODE_BIN to its path, or SUBHARNESS_SERVER to a running opencode server.";
  }
  return msg;
}

function errorResult(e: unknown): ToolResult {
  return { content: [{ type: "text", text: `Error: ${errorText(e)}` }], isError: true };
}

/** Wraps a tool handler: a string becomes a text result, and a thrown error an `isError` result. */
export function tool<A>(fn: (a: A, extra: Extra) => Promise<string | ToolResult>) {
  return async (a: A, extra: Extra): Promise<ToolResult> => {
    try {
      const r = await fn(a, extra);
      return typeof r === "string" ? { content: [{ type: "text", text: r }] } : r;
    } catch (e) {
      return errorResult(e);
    }
  };
}

/** True when a foreground agent or send_message call ran its task to a failure (the generic tools then set isError). */
export function failed(r: OpResult): boolean {
  return !r.background && r.records.length === 1 && r.records[0].status === "failed";
}

export function statusLine(rec: TaskRecord, idLabel = "task_id"): string {
  const c = rec.counters;
  let line = `${idLabel}: ${rec.id} | status: ${rec.status} | steps ${c.steps}, edits ${c.edits}, compactions ${c.compactions}, nudges ${c.nudges}`;
  if (rec.worktree) line += ` | worktree ${rec.worktree.path} (${rec.worktree.branch})`;
  return line;
}

/** A finished task's result, error and status line. */
function finalReport(rec: TaskRecord, idLabel = "task_id"): string {
  const parts: string[] = [];
  if (rec.result) parts.push(rec.result);
  if (rec.error) parts.push(`Error: ${rec.error}`);
  parts.push(statusLine(rec, idLabel));
  return parts.join("\n\n");
}

/**
 * A task's report: for a running or queued task, that it moved to the background and how to follow it; otherwise its
 * result, error and status line.
 */
export function report(rec: TaskRecord, idLabel = "task_id", waitHint = WAIT_HINT): string {
  if (rec.status === "running" || rec.status === "queued") return `Moved to the background; ${waitHint}.\n\n${statusLine(rec, idLabel)}`;
  return finalReport(rec, idLabel);
}

/**
 * A poll's report (a read or output tool called on a task that may still be running): for a running or queued task a
 * status line saying so and naming `tool` to call again; otherwise its result, error and status line.
 */
export function pollReport(rec: TaskRecord, idLabel: string, tool: string): string {
  if (rec.status === "running" || rec.status === "queued") return `Still running (${idLabel}=${rec.id}); call ${tool} again to wait.\n\n${statusLine(rec, idLabel)}`;
  return finalReport(rec, idLabel);
}

/**
 * `p` as given (made absolute) and with symlinks resolved. A path that no longer exists is resolved through its
 * deepest existing ancestor, so a removed worktree under a symlinked folder still compares equal.
 */
export function pathForms(p: string): string[] {
  const abs = resolve(p);
  let head = abs;
  const tail: string[] = [];
  for (;;) {
    try {
      const real = join(realpathSync(head), ...tail);
      return real === abs ? [abs] : [abs, real];
    } catch {
      const up = dirname(head);
      if (up === head) return [abs];
      tail.unshift(basename(head));
      head = up;
    }
  }
}

function checkId(id: string): string {
  if (!TASK_ID.test(id)) throw new ToolError(`invalid task id "${id}": use the task_id an earlier call returned`);
  return id;
}
export function createOps(server: McpServer, deps: ToolDeps): Ops {
  const { cfg, backend, registry, limiter } = deps;
  const progressMs = deps.progressMs ?? 10_000;
  const stopGraceMs = deps.stopGraceMs ?? 10_000;
  const running = new Map<string, Run>();
  // Ids a send_message is preparing (awaiting the backend) before its run is registered in `running`.
  const reserved = new Set<string>();
  // Interrupts in flight (every one a run sends), by task id; see RunDeps.
  const pendingInterrupts = new Map<string, Promise<void>>();

  const startRun = (rec: TaskRecord, prompt: string) => {
    const ac = new AbortController();
    rec.status = "queued";
    registry.upsert(rec);
    const run: Run = { promise: undefined as unknown as Promise<TaskRecord>, ac, detached: false };
    const writer = { upsert: (r: TaskRecord) => { if (!run.detached) registry.upsert(r); } };
    // An interrupt a guard stop or stop abandoned may still land: wait for it (bounded) while the record shows queued, holding no slot.
    const stale = pendingInterrupts.get(rec.id);
    const go = () => limiter
      // A run stopped while queued leaves the record alone: a later send_message may own it by then.
      .run((release) => {
        run.release = release;
        return ac.signal.aborted ? Promise.resolve(rec) : runTask({ cfg, backend, registry: writer, guardGraceMs: Math.min(stopGraceMs, 5000), pendingInterrupts }, rec, prompt, ac.signal);
      });
    let onAbort: (() => void) | undefined;
    const promise = (stale
      ? Promise.race([bounded(stale, cfg.httpTimeoutMs), new Promise<void>((resolve) => { onAbort = () => resolve(); ac.signal.addEventListener("abort", onAbort, { once: true }); })])
        .then(() => { if (onAbort) ac.signal.removeEventListener("abort", onAbort); return ac.signal.aborted ? rec : go(); })
      : go())
      .catch((e) => {
        if (run.detached) return rec;
        rec.status = "failed";
        rec.error = e instanceof Error ? e.message : String(e);
        rec.finishedAt = Date.now();
        registry.upsert(rec);
        return rec;
      })
      .finally(() => {
        if (running.get(rec.id)?.promise === promise) running.delete(rec.id);
      });
    run.promise = promise;
    running.set(rec.id, run);
    return promise;
  };

  /** Waits up to `seconds` for the promises, sending progress notifications if the request asked for them. */
  const waitFor = async (promises: Promise<unknown>[], seconds: number, extra: Extra, ids: string[]): Promise<boolean> => {
    const token = extra._meta?.progressToken;
    let n = 0;
    const progress = token === undefined ? undefined : setInterval(() => {
      const msg = ids.map((id) => {
        const r = registry.get(id);
        return r ? `${id}: ${r.status}, ${r.counters.steps} steps, ${r.counters.edits} edits` : id;
      }).join("; ");
      extra.sendNotification({ method: "notifications/progress", params: { progressToken: token, progress: ++n, message: msg } }).catch(() => {});
    }, progressMs);
    let timer: NodeJS.Timeout | undefined;
    try {
      const done = Promise.all(promises).then(() => true);
      const timeout = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), seconds * 1000); });
      return await Promise.race([done, timeout]);
    } finally {
      clearTimeout(timer);
      if (progress) clearInterval(progress);
    }
  };

  const opResult = (text: string, records: TaskRecord[], background = false, notes: Record<string, string> = {}): OpResult => ({ text, records, background, notes });

  const foreground = async (
    rec: TaskRecord, promise: Promise<TaskRecord>, background: boolean | undefined, extra: Extra, warning?: string,
  ): Promise<OpResult> => {
    const w = warning ? `${warning}\n\n` : "";
    const withWarning = (r: OpResult): OpResult => (warning ? { ...r, warning } : r);
    if (background) return withWarning(opResult(`${w}Started in the background; call wait with this task_id.\n\n${statusLine(rec)}`, [rec], true));
    const finished = await waitFor([promise], cfg.foregroundSeconds, extra, [rec.id]);
    if (!finished) return withWarning(opResult(`${w}${BACKGROUND_TEXT}\n\n${statusLine(rec)}`, [rec], true));
    const r = await promise;
    return withWarning(opResult(w + finalReport(r), [r]));
  };


  /**
   * opencode's file tools follow symlinks without checking where they lead, so a read-only agent can read through
   * a tracked link that leaves the project. Not refused (reading is the user's own trust decision), but named.
   */
  const symlinkWarning = async (dir: string): Promise<string | undefined> => {
    let links: string[];
    try {
      if (!(await isGitWorkTree(dir))) return undefined;
      links = await projectOutwardSymlinks(dir);
    } catch {
      return undefined;
    }
    if (!links.length) return undefined;
    const more = links.length > 5 ? ` and ${links.length - 5} more` : "";
    return `Warning: the project tracks symlinks that lead outside it, which the read-only agent can read through: ${links.slice(0, 5).join(", ")}${more}.`;
  };

  const roots = async (): Promise<string[]> => {
    if (!server.server.getClientCapabilities()?.roots) return [];
    try {
      const r = await server.server.listRoots(undefined, { timeout: 5000 });
      return r.roots.map((x) => x.uri);
    } catch {
      return [];
    }
  };

  /** Shared and URL servers can't get our agents injected: they must already be defined there. */
  const checkAgentAvailable = async (agent: string, dir?: string) => {
    if (cfg.server.kind === "private" || !PLUGIN_AGENTS.includes(agent)) return;
    const available = await backend.agents(dir);
    if (available.includes(agent)) return;
    throw new ToolError(
      `the ${agent} agent is not defined on this opencode server (SUBHARNESS_SERVER=${cfg.server.kind === "url" ? cfg.server.url : "shared"}). ` +
      `Read-only enforcement needs it: use private mode (SUBHARNESS_SERVER=private), or define ${PLUGIN_AGENTS.join(" and ")} in your opencode config.`,
    );
  };

  /** Refuses `/`, the home directory and folders above it, unless SUBHARNESS_ALLOW_BROAD_DIR is set. */
  const checkNotBroad = (dir: string) => {
    if (cfg.allowBroadDir) return;
    const problem = broadDirProblem(dir, [homedir(), process.env.HOME]);
    if (problem) throw new ToolError(problem);
  };

  /**
   * A session id the registry has never seen (or no longer has: records are pruned after 7 days), taken over as a
   * read-only task in its own directory. A session that worked in one of our worktrees was an editing task, whose
   * session rules a read-only record would not show: refused. The path check can miss (a state dir moved or renamed
   * since), so the session's own rules are cleared too, leaving only the reader agent's; if that fails, the session
   * is not adopted. Rejects for a session opencode does not know.
   */
  const adopt = async (id: string, description: string): Promise<TaskRecord> => {
    const dir = await backend.sessionDirectory(id);
    // Raw and real forms of both sides: a removed worktree has no realpath, and either side may name a symlink.
    const worktrees = pathForms(join(cfg.stateDir, "worktrees"));
    const dirs = pathForms(dir);
    // Worktrees live in <repo>/.subharness/worktrees; <stateDir>/worktrees is where versions before 0.5 put them.
    if (dirs.some((d) => isSubharnessWorktreePath(d) || worktrees.some((w) => d === w || d.startsWith(w + sep)))) {
      throw new ToolError(`task ${id}: this was an editing task whose record expired; start a new task (its session worked in ${dir})`);
    }
    try {
      await backend.setSessionPermissions(id, []);
    } catch (e) {
      if (e instanceof BackendUnavailable) throw e;
      throw new ToolError(`task ${id}: could not clear its session rules, so it is not taken over read-only (${e instanceof Error ? e.message : String(e)})`);
    }
    return {
      id, description, agent: READER, cwd: dir, mode: "read", status: "interrupted",
      createdAt: Date.now(), counters: { steps: 0, edits: 0, compactions: 0, nudges: 0 },
    };
  };

  /** An editor in cwd (no worktree) is refused when the git project tracks symlinks leading outside it. */
  const checkInPlaceSymlinks = async (dir: string) => {
    if (!(await isGitWorkTree(dir))) return;
    let links: string[];
    try {
      links = await projectOutwardSymlinks(dir);
    } catch (e) {
      links = [`(could not check: ${e instanceof Error ? e.message : String(e)})`];
    }
    if (links.length) {
      throw new ToolError(
        `editing refused: the project tracks symlinks that lead outside it, through which an editing agent could change files elsewhere: ${links.join(", ")}. ` +
        "Remove or retarget them, or run read-only.",
      );
    }
  };

  /**
   * One line when a sandboxed shell mode will run without the OS sandbox: the host can't sandbox, or opencode failed
   * to install or load the sandbox plugin (checked for `dir`, which opencode has loaded by now).
   */
  const sandboxLine = async (mode: ShellMode, dir: string): Promise<string | undefined> => {
    if (cfg.server.kind !== "private" || (mode !== "sandbox" && mode !== "allowlist")) return undefined;
    const host = (deps.sandboxStatus ?? (() => hostSandboxStatus(cfg.server.kind)))();
    if (host.state === "unavailable") return `Warning: the shell runs without OS sandboxing: ${host.why} (the sandbox is in permissive mode).`;
    const plugin = await backend.sandboxPlugin?.(dir).catch(() => undefined);
    const st = applyPluginState(host, plugin);
    return st.state === "not-loaded" && st.unconfined ? `Warning: the shell runs without OS sandboxing: ${st.why}.` : undefined;
  };

  return {
    async agent(args: AgentArgs, extra: Extra): Promise<OpResult> {
      const wantWorktree = args.worktree;
      const agent = args.subagent_type ?? READER;
      if (!PLUGIN_AGENTS.includes(agent)) {
        throw new ToolError(
          `subagent_type "${agent}" is not available: subharness runs only ${READER} (read-only) and ${EDITOR} ` +
          `(with worktree: true or false), whose permissions it sets itself; opencode's own agents can't be confined reliably`,
        );
      }
      // Readers ignore worktree and shell.
      const editing = agent === EDITOR;
      if (editing && wantWorktree === undefined) {
        throw new ToolError(`${EDITOR} changes files: set worktree: true to run it in a new git worktree on its own branch, or worktree: false to let it work in cwd`);
      }
      const useWorktree = editing && wantWorktree === true;
      if (args.cwd !== undefined) {
        let isDir = false;
        try { isDir = statSync(args.cwd).isDirectory(); } catch { /* missing */ }
        if (!isDir) throw new ToolError(`cwd "${args.cwd}" does not exist or is not a directory`);
      }
      const dir = resolveProjectDir(args.cwd, await roots(), deps.processCwd);
      if (!dir) throw new ToolError("no usable project directory: pass cwd");
      checkNotBroad(dir);
      const shell = editing ? resolveShell(args.shell, cfg.server.kind, cfg) : undefined;
      if (useWorktree && !(await isGitWorkTree(dir))) {
        throw new ToolError(`worktree: true needs a git work tree, and ${dir} is not inside one; use worktree: false to edit in place, or pick a git repository as cwd`);
      }
      if (editing && !useWorktree) await checkInPlaceSymlinks(dir);
      await backend.start();
      await checkAgentAvailable(agent, dir);
      const mode: TaskRecord["mode"] = editing ? "edit" : "read";
      let model: string | undefined;
      if (args.model !== undefined) {
        let r = resolveModel(args.model, await backend.models(dir), cfg.preferredProviders);
        // opencode loads a directory's providers lazily, some after others: give a missing model a moment.
        for (const deadline = Date.now() + MODEL_GRACE_MS; "none" in r && Date.now() < deadline;) {
          await new Promise((res) => setTimeout(res, 200));
          r = resolveModel(args.model, await backend.models(dir), cfg.preferredProviders);
        }
        if ("candidates" in r) throw new ToolError(`model "${args.model}" is ambiguous; pick one of: ${r.candidates.join(", ")}`);
        if ("none" in r) throw new ToolError(`no model matches "${args.model}"; list the available ones with the models tool`);
        model = r.id;
      } else if (mode === "read") {
        model = cfg.readModel;
      }
      let worktree: Worktree | undefined;
      let wtPaths: string[] | undefined;
      if (useWorktree) {
        worktree = await createWorktree(dir, `w${randomBytes(6).toString("hex")}`);
        let links: string[];
        try {
          links = await outwardSymlinks(worktree);
        } catch (e) {
          links = [`(could not check: ${e instanceof Error ? e.message : String(e)})`];
        }
        if (links.length) {
          let cleanup = "";
          try { await removeWorktree(dir, worktree); } catch (e) {
            cleanup = ` The worktree could not be removed (${e instanceof Error ? e.message : String(e)}): remove ${worktree.path} and branch ${worktree.branch} by hand.`;
          }
          throw new ToolError(
            `worktree refused: the repository tracks symlinks that lead outside the worktree, through which an editing agent could change files elsewhere: ${links.join(", ")}.` +
            ` Remove or retarget them, or run read-only.${cleanup}`,
          );
        }
      }
      const sessionCwd = worktree?.path ?? dir;
      let id: string;
      try {
        // The sandbox must list the worktree's git paths before its first session opens the directory.
        if (worktree && backend.sandbox) {
          wtPaths = sandboxPaths(worktree);
          if (wtPaths) await backend.sandbox.add(wtPaths);
        }
        id = await backend.createSession({
          cwd: sessionCwd, title: args.description, ...(shell ? { permissions: sessionRules({ shell: shell.mode, allow: cfg.shellAllow }) } : {}),
        });
        if (!TASK_ID.test(id)) throw new ToolError(`opencode returned an unusable session id "${id}"`);
      } catch (e) {
        // No task record will show the worktree, so remove it (and its branch) now.
        if (worktree) {
          if (wtPaths) await backend.sandbox?.remove(wtPaths).catch(() => {});
          try { await removeWorktree(dir, worktree); } catch (r) {
            const why = r instanceof Error ? r.message : String(r);
            throw new ToolError(`${e instanceof Error ? e.message : String(e)}. The worktree could not be removed (${why}): remove ${worktree.path} and branch ${worktree.branch} by hand.`);
          }
        }
        throw e;
      }
      const rec: TaskRecord = {
        id, description: args.description, agent, cwd: sessionCwd, mode, status: "queued", createdAt: Date.now(),
        counters: { steps: 0, edits: 0, compactions: 0, nudges: 0 },
      };
      if (model !== undefined) rec.model = model;
      if (worktree) rec.worktree = worktree;
      if (shell) rec.shell = shell.mode;
      if (args.max_turns !== undefined) rec.maxTurns = args.max_turns;
      const notes = [mode === "read" ? await symlinkWarning(dir) : undefined, shell?.note, shell ? await sandboxLine(shell.mode, sessionCwd) : undefined];
      const warning = notes.filter(Boolean).join("\n") || undefined;
      const promise = startRun(rec, args.prompt);
      return foreground(rec, promise, args.run_in_background, extra, warning);
    },

    async sendMessage(args: { task_id: string; message: string; run_in_background?: boolean }, extra: Extra): Promise<OpResult> {
      const id = checkId(args.task_id);
      // Check and reserve with no await in between, so two concurrent calls can't both start a run.
      if (running.has(id) || reserved.has(id)) throw new ToolError(`task ${id} is already running; wait for it or stop it first`);
      reserved.add(id);
      let promise: Promise<TaskRecord>;
      let rec: TaskRecord;
      let warning: string | undefined;
      try {
        rec = registry.get(id) ?? await adopt(id, "adopted opencode session").catch((e) => {
          if (e instanceof ToolError || e instanceof BackendUnavailable) throw e;
          throw new ToolError(`unknown task id "${id}": neither this server nor opencode knows it`);
        });
        if (registry.ownedByOtherLive(rec)) {
          throw new ToolError(`task ${id} belongs to the subharness server of another Claude Code window (process ${rec.owner}), which is still running; continue it from that window`);
        }
        if (!PLUGIN_AGENTS.includes(rec.agent)) {
          throw new ToolError(`task ${id} uses ${rec.agent}, which subharness v0.1 no longer runs; start a new task with ${READER} or ${EDITOR}`);
        }
        if (!rec.worktree) checkNotBroad(rec.cwd);
        const editing = rec.mode === "edit";
        // Resume reuses the stored mode, re-checked against today's settings (SUBHARNESS_SHELL_MODES above all).
        const shell = editing ? resolveShell(rec.shell ?? "none", cfg.server.kind, cfg) : undefined;
        if (editing && !rec.worktree) await checkInPlaceSymlinks(rec.cwd);
        await backend.start();
        await checkAgentAvailable(rec.agent, rec.cwd);
        if (shell) {
          // This process's sandbox may not list the worktree yet (a new server since the task started).
          const paths = rec.worktree && backend.sandbox ? sandboxPaths(rec.worktree) : undefined;
          if (paths) await backend.sandbox!.add(paths);
          // The session keeps the rules it was created with: set today's, so a change of settings reaches it.
          await backend.setSessionPermissions(id, sessionRules({ shell: shell.mode, allow: cfg.shellAllow }));
          rec.shell = shell.mode;
        }
        delete rec.result;
        warning = (shell ? await sandboxLine(shell.mode, rec.cwd) : await symlinkWarning(rec.cwd));
        promise = startRun(rec, args.message);
      } finally {
        reserved.delete(id);
      }
      return foreground(rec, promise, args.run_in_background, extra, warning);
    },

    async wait(args: { task_id: string | string[]; timeout_seconds?: number }, extra: Extra): Promise<OpResult> {
      const ids = [...new Set((Array.isArray(args.task_id) ? args.task_id : [args.task_id]).map(checkId))];
      const notes = new Map<string, string>();
      for (const id of ids) {
        if (registry.get(id)) continue;
        // Never seen: take the opencode session over and show its last reply.
        let reply: string;
        let rec: TaskRecord;
        try {
          rec = await adopt(id, "adopted opencode session");
          reply = await backend.lastReply(id);
        } catch (e) {
          if (e instanceof BackendUnavailable || e instanceof ToolError) throw e;
          throw new ToolError(`unknown task id "${id}": neither this server nor opencode knows it`);
        }
        rec.result = reply;
        registry.upsert(rec);
        notes.set(id, "Adopted an opencode session this server had not seen; its run state is unknown, this is its last reply.");
      }
      const seconds = Math.min(args.timeout_seconds ?? cfg.foregroundSeconds, cfg.foregroundSeconds);
      const pending: Promise<unknown>[] = ids.map((id) => running.get(id)?.promise).filter((p): p is Promise<TaskRecord> => p !== undefined);
      // A task another window's server runs: follow it through the shared task list. If that server has exited, the
      // task is marked interrupted as a restart would (its run state is unknown) and no longer followed.
      const gone = new Map<string, number | undefined>();
      const active = (id: string) => {
        const rec = registry.get(id);
        if (rec?.status !== "running" && rec?.status !== "queued") return false;
        if (running.has(id)) return true;
        const owner = rec.owner;
        if (!registry.markOrphanInterrupted(id)) return true;
        gone.set(id, owner);
        checkInterruptedWorktrees(registry); // as at startup: an editing run cut short skipped its .git check
        return false;
      };
      const timers: NodeJS.Timeout[] = [];
      for (const id of ids) {
        if (running.has(id) || !active(id)) continue;
        pending.push(new Promise<void>((resolve) => {
          const iv = setInterval(() => { if (!active(id)) { clearInterval(iv); resolve(); } }, REMOTE_POLL_MS);
          timers.push(iv);
        }));
      }
      try {
        if (pending.length) await waitFor(pending, seconds, extra, ids);
      } finally {
        for (const iv of timers) clearInterval(iv);
      }
      const out = ids.map((id) => {
        const rec = registry.get(id)!;
        const body = rec.status === "running" || rec.status === "queued" ? statusLine(rec) : finalReport(rec);
        if (gone.has(id)) {
          notes.set(id, `The subharness server that ran this task (process ${gone.get(id) ?? "unknown"}) is no longer running, so it was ` +
            "marked interrupted, as a restart would mark it; its run state is unknown. send_message resumes it.");
        }
        return notes.has(id) ? `${notes.get(id)}\n\n${body}` : body;
      });
      const records = ids.map((id) => registry.get(id)!);
      const neutral: Record<string, string> = {};
      for (const id of ids) {
        if (gone.has(id)) {
          neutral[id] = `The subharness server that ran this task (process ${gone.get(id) ?? "unknown"}) is no longer running, so it was ` +
            "marked interrupted, as a restart would mark it; its run state is unknown. A follow-up message resumes it.";
        } else if (notes.has(id)) {
          neutral[id] = notes.get(id)!;
        }
      }
      return opResult(out.join("\n\n---\n\n"), records, records.some((r) => r.status === "running" || r.status === "queued"), neutral);
    },

    async stop(args: { task_id: string }, idLabel = "task_id"): Promise<OpResult> {
      const id = checkId(args.task_id);
      const entry = running.get(id);
      const rec = registry.get(id);
      if (!entry || !rec) {
        if (!rec) throw new ToolError(`unknown task id "${id}"`);
        if (registry.ownedByOtherLive(rec) && (rec.status === "running" || rec.status === "queued")) {
          throw new ToolError(`task ${id} runs in the subharness server of another Claude Code window (process ${rec.owner}); stop it from that window`);
        }
        return opResult(`Task ${id} is not running.\n\n${finalReport(rec, idLabel)}`, [rec]);
      }
      if (rec.status === "queued") {
        // Not started: it would hold the caller until a slot frees, so mark it now; the runner skips it later.
        entry.ac.abort();
        running.delete(id);
        rec.status = "stopped";
        rec.error = "stopped before it started";
        rec.finishedAt = Date.now();
        registry.upsert(rec);
        return opResult(finalReport(rec, idLabel), [rec]);
      }
      entry.ac.abort();
      let timer: NodeJS.Timeout | undefined;
      const settled = await Promise.race([
        entry.promise,
        new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), stopGraceMs); }),
      ]);
      clearTimeout(timer);
      if (settled) return opResult(finalReport(settled, idLabel), [settled]);
      // The run did not settle (opencode may not answer the interrupt): give up on it. It keeps its record object
      // but writes no more; the registry gets a copy marked stopped, and the run's slot is freed now (only once).
      entry.detached = true;
      entry.release?.();
      if (running.get(id) === entry) running.delete(id);
      const stopped: TaskRecord = {
        ...rec, counters: { ...rec.counters }, status: "stopped", finishedAt: Date.now(),
        error: `stopped by the caller; the run did not settle within ${stopGraceMs / 1000} s (opencode may not have answered the interrupt) and was abandoned`,
      };
      registry.upsert(stopped);
      return opResult(finalReport(stopped, idLabel), [stopped]);
    },

    ownedHere(rec: TaskRecord): boolean {
      return !registry.ownedByOtherLive(rec);
    },

    async list(): Promise<OpResult> {
      registry.prune(); // finished results older than 7 days, also on a long-running server
      const tasks = registry.list();
      const lines = tasks.length
        ? tasks.map((t) => `- ${statusLine(t)} | ${t.agent}${t.model ? ` on ${t.model}` : ""} | ${t.description} | ${new Date(t.createdAt).toISOString()}`)
        : ["No tasks."];
      return opResult(`Tasks:\n${lines.join("\n")}\n\nAgent types: ${READER} (read-only, the default), ${EDITOR} (edits; needs worktree: true or false).`, tasks);
    },

    async models(args: { filter?: string }): Promise<OpResult> {
      const words = (args.filter ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      const models = (await backend.models()).filter((m) => {
        const hay = `${m.id} ${m.name}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      });
      if (!models.length) return opResult(words.length ? `No model matches "${args.filter}".` : "opencode lists no models.", []);
      return opResult(models.map((m) => `- ${m.id} (${m.name})${m.free ? " free" : ""}${m.variants.length ? ` variants: ${m.variants.join(", ")}` : ""}`).join("\n"), []);
    },

    async config(args: { provider?: string; all?: boolean }): Promise<OpResult> {
      return opResult(await configReport(deps, args), []);
    },
  };
}
