// Runs one turn of a task: prompt, watch the events through RunMonitor (nudge, stop), collect the report.
import { existsSync } from "node:fs";
import type { Backend, BackendEvent } from "./backend.ts";
import type { Config } from "./config.ts";
import { RunMonitor } from "./guards.ts";
import type { TaskRecord, TaskRegistry } from "./registry.ts";
import { changedFiles, restoreDotGit } from "./worktree.ts";

export interface RunDeps {
  cfg: Config;
  backend: Backend;
  /** Only upsert is used: the tools pass a writer that goes quiet once stop gives up on the run. */
  registry: Pick<TaskRegistry, "upsert">;
  now?: () => number;
  /** How often the time guards are checked (default 1000 ms). */
  tickMs?: number;
  /** The longest a guard stop waits for opencode to answer the interrupt, and then the reply read (default 5000 ms). */
  guardGraceMs?: number;
  /**
   * Interrupts in flight, by task id (guard stops, nudges and caller stops). runTask adds each one when it is sent,
   * chained after an earlier one still pending, and removes it once it settles; the run that send_message starts
   * awaits it (bounded) before sending a new turn to that task.
   */
  pendingInterrupts?: Map<string, Promise<void>>;
}

/** Resolves with `p`'s value, or undefined once `ms` pass or `p` fails; the timer is always cleared. */
export async function bounded<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      p.catch(() => undefined),
      new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), ms); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const SAVE_EVERY_MS = 1000;
// Only a turn that ends before its first step (or text) is caught; one that was aborted after some output still completes.
export const EMPTY_TURN = "the turn ended without an answer; it may have been interrupted";
export const DOT_GIT_MODIFIED = "worktree .git was modified by the subagent; restored";

/**
 * The `.git` check runTask does at the end of a run, for runs a server exit cut short: every interrupted edit
 * task whose worktree still exists gets its `.git` checked and, if changed, restored; such a task is marked
 * failed with the same message. Returns the ids marked failed.
 */
export function checkInterruptedWorktrees(registry: TaskRegistry, now: () => number = Date.now): string[] {
  const failed: string[] = [];
  for (const rec of registry.list()) {
    const wt = rec.worktree;
    if (rec.status !== "interrupted" || rec.mode !== "edit" || !wt?.dotGit || !existsSync(wt.path)) continue;
    if (registry.ownedByOtherLive(rec)) continue; // another window's server may be resuming it
    let error: string | undefined;
    try {
      if (restoreDotGit({ path: wt.path, dotGit: wt.dotGit })) error = DOT_GIT_MODIFIED;
    } catch (e) {
      error = `worktree .git was modified by the subagent and could not be restored: ${message(e)}`;
    }
    if (error === undefined) continue;
    registry.upsert({ ...rec, status: "failed", error, finishedAt: rec.finishedAt ?? now() });
    failed.push(rec.id);
  }
  return failed;
}

export function truncate(text: string, max: number): string {
  if (max <= 0 || text.length <= max) return text;
  return `${text.slice(0, max)}\n[truncated: ${text.length - max} more characters]`;
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

type Next = IteratorResult<BackendEvent>;

/**
 * Sends `text` to the task's session and follows it until the turn ends, a guard stops it or `signal` aborts
 * (the caller's stop). A nudge interrupts the current turn and, once it is idle, prompts the same session
 * with the nudge message, so only one turn runs at a time. The record is saved as the run progresses.
 */
export async function runTask(deps: RunDeps, rec: TaskRecord, text: string, signal: AbortSignal): Promise<TaskRecord> {
  const { cfg, backend, registry } = deps;
  const now = deps.now ?? Date.now;
  const tickMs = deps.tickMs ?? 1000;
  const grace = deps.guardGraceMs ?? 5000;
  const finish = (status: TaskRecord["status"], error?: string) => {
    rec.status = status;
    if (error === undefined) delete rec.error; else rec.error = error;
    rec.finishedAt = now();
    registry.upsert(rec);
    return rec;
  };
  if (signal.aborted) return finish("stopped", "stopped before it started");

  rec.status = "running";
  delete rec.error;
  delete rec.finishedAt;
  registry.upsert(rec);

  const base = { ...rec.counters };
  const monitor = new RunMonitor(cfg, rec.mode, rec.maxTurns, now());
  const sync = () => {
    const c = monitor.counters;
    rec.counters = { steps: base.steps + c.steps, edits: base.edits + c.edits, compactions: base.compactions + c.compactions, nudges: base.nudges + c.nudges };
  };
  let lastSave = now();
  const saveSoon = () => {
    if (now() - lastSave >= SAVE_EVERY_MS) { registry.upsert(rec); lastSave = now(); }
  };

  const ac = new AbortController();
  const it = backend.events(rec.id, ac.signal)[Symbol.asyncIterator]();
  const pull = () => { const p = it.next(); p.catch(() => {}); return p; };
  let next: Promise<Next> = pull();
  const aborted = new Promise<"abort">((resolve) => {
    if (signal.aborted) resolve("abort");
    else signal.addEventListener("abort", () => resolve("abort"), { once: true });
  });
  // Every interrupt this run sends is remembered until it settles, so send_message can wait for one still in flight (see RunDeps).
  const pending = deps.pendingInterrupts;
  const interrupt = () => {
    const p = backend.interrupt(rec.id).catch(() => {});
    if (pending) {
      const prev = pending.get(rec.id);
      const all: Promise<void> = prev ? Promise.all([prev, p]).then(() => {}) : p;
      pending.set(rec.id, all);
      void all.then(() => { if (pending.get(rec.id) === all) pending.delete(rec.id); });
    }
    return p;
  };
  let interruptTimedOut = false;
  let guardDeadline = 0;
  const boundedInterrupt = async () => {
    const p = interrupt();
    guardDeadline = Date.now() + grace;
    let timer: NodeJS.Timeout | undefined;
    const answered = await Promise.race([
      p.then(() => true),
      new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), grace); }),
    ]);
    clearTimeout(timer);
    interruptTimedOut = !answered; // per call: a later answered interrupt must not inherit an earlier timeout
  };
  let guardStopped = false;
  let output = false; // any text, step, edit or compaction event in this run
  let outcome: { status: TaskRecord["status"]; error?: string } | undefined;
  let providerError: string | undefined;
  let pendingNudge: string | undefined;
  // True once the turn this run prompted has started (execution.started after the prompt). Events before that
  // belong to an earlier turn, e.g. a late interrupt landing on a session we just prompted, and are dropped.
  let turnStarted = false;

  // One timer for the whole run wakes the loop when no event comes; the time guards are checked on every
  // pass, so a stream of events that never pauses cannot starve them.
  let wake!: (v: "tick") => void;
  let tick = new Promise<"tick">((resolve) => { wake = resolve; });
  const interval = setInterval(() => wake("tick"), tickMs);
  interval.unref();
  try {
    await backend.prompt(rec.id, { text, agent: rec.agent, model: rec.model });
    while (!outcome) {
      const r = await Promise.race([next, tick, aborted]);
      if (r === "abort") {
        await interrupt();
        outcome = { status: "stopped", error: "stopped by the caller" };
        break;
      }
      if (r === "tick") {
        tick = new Promise<"tick">((resolve) => { wake = resolve; });
      } else if (r.done) {
        outcome = { status: "failed", error: "the opencode event stream ended before the task finished" };
      } else {
        next = pull();
        const ev = r.value;
        if (ev.type === "turn_started") {
          turnStarted = true;
          monitor.observe(ev, now()); // counts as activity for the idle guard
        } else if (!turnStarted) {
          // A stale event of an earlier turn: ignored. Deliberately not activity for the idle guard either, so a
          // session still busy with an old turn can be idle-stopped.
        } else if (ev.type === "error") {
          providerError = ev.message;
        } else if (ev.type === "idle") {
          if (pendingNudge !== undefined) {
            const nudge = pendingNudge;
            pendingNudge = undefined;
            providerError = undefined;
            turnStarted = false;
            await backend.prompt(rec.id, { text: nudge, agent: rec.agent, model: rec.model });
            monitor.nudged();
            sync();
            registry.upsert(rec);
          } else {
            outcome = providerError !== undefined ? { status: "failed", error: providerError }
              : output ? { status: "completed" }
              : { status: "failed", error: EMPTY_TURN };
          }
        } else {
          output = true;
          const v = monitor.observe(ev, now());
          sync();
          if (v.kind === "nudge" && pendingNudge === undefined) {
            pendingNudge = v.message;
            // Bounded: a hung opencode must not block the loop (the idle and hard guards run in it); the nudge goes out on the next idle event.
            // An interrupt abandoned here may still land later, on the nudge turn or on a send_message turn; send_message waits for it (pendingInterrupts).
            await boundedInterrupt();
          } else if (v.kind === "stop") {
            outcome = { status: "stopped", error: `stopped by the run guard: ${v.reason}` };
            guardStopped = true;
            // An interrupt abandoned after the grace may still reach opencode later (a paused server resuming) and
            // abort a turn started after it: the nudge turn, or a send_message turn. send_message therefore awaits
            // an abandoned interrupt (pendingInterrupts) before it sends, and an empty turn fails (EMPTY_TURN).
            await boundedInterrupt();
          }
          saveSoon();
        }
      }
      if (!outcome) {
        const t = monitor.checkTime(now());
        if (t.kind === "stop") {
          outcome = { status: "stopped", error: `stopped by the run guard: ${t.reason}` };
          guardStopped = true;
          // Late-interrupt caveat as above.
          await boundedInterrupt();
        }
      }
    }
  } catch (e) {
    outcome = { status: "failed", error: message(e) };
  } finally {
    clearInterval(interval);
    ac.abort();
  }

  sync();
  let report = "";
  try {
    if (outcome.status === "completed") report = await backend.lastReply(rec.id);
    else if (guardStopped) {
      // One grace for the whole guard stop: no read when the server did not answer the interrupt, else only the time left.
      if (!interruptTimedOut) report = (await bounded(backend.lastReply(rec.id), Math.max(0, guardDeadline - Date.now()))) ?? "";
    } else {
      // A stopped or failed run may sit on an opencode that no longer answers: do not wait for its reply.
      // On purpose, a slow reply read after a caller stop (capped at guardGraceMs) may give an empty partial report.
      const read = backend.lastReply(rec.id);
      report = (await bounded(read, grace)) ?? "";
    }
  } catch (e) {
    if (outcome.status === "completed") outcome = { status: "failed", error: `could not read the reply: ${message(e)}` };
  }
  report = truncate(report, cfg.maxOutputChars);
  if (rec.mode === "edit" && rec.worktree?.dotGit) {
    try {
      if (restoreDotGit({ path: rec.worktree.path, dotGit: rec.worktree.dotGit })) {
        outcome = { status: "failed", error: DOT_GIT_MODIFIED + (outcome.error ? ` (the run itself: ${outcome.error})` : "") };
      }
    } catch (e) {
      outcome = { status: "failed", error: `worktree .git was modified by the subagent and could not be restored: ${message(e)}` };
    }
  }
  if (rec.mode === "edit" && rec.worktree) {
    try {
      const { path, gitDir } = rec.worktree;
      if (!gitDir) throw new Error("this task's record has no stored git dir, and the worktree's own .git is not trusted");
      const files = await changedFiles({ path, gitDir });
      report += files.length
        ? `\n\nChanged files in ${rec.worktree.path} (branch ${rec.worktree.branch}):\n${files.map((f) => `- ${f}`).join("\n")}`
        : `\n\nNo files changed in ${rec.worktree.path}.`;
    } catch (e) {
      report += `\n\nCould not list changed files: ${message(e)}`;
    }
  }
  rec.result = report;
  return finish(outcome.status, outcome.error);
}
