// Run guards: pure rules that decide when a running subagent needs a nudge or must be stopped.
// The runner feeds every backend event to `observe`, calls `checkTime` on a timer and, on a nudge,
// prompts the same session with the message and then calls `nudged()`.
import type { BackendEvent } from "./backend.ts";
import type { Config } from "./config.ts";
import type { TaskRecord } from "./registry.ts";

export type Verdict =
  | { kind: "ok" }
  | { kind: "nudge"; message: string; reason: "loop" | "stall" | "read-budget" }
  | { kind: "stop"; reason: "looping" | "stalled" | "over-budget" | "max-turns" | "idle" | "timeout" };

const OK: Verdict = { kind: "ok" };

const MESSAGES = {
  loop: "You have compacted your context without changing any file. Make the next concrete change now, one file at a time.",
  stall: "You have taken many steps without editing a file. Write the first change now and continue file by file.",
  "read-budget": "You have read enough. Answer now from what you have.",
} as const;

const STOPS = { loop: "looping", stall: "stalled", "read-budget": "over-budget" } as const;

export class RunMonitor {
  private cfg: Config;
  private mode: "read" | "edit";
  private maxTurns: number;
  private startedAt: number;
  private lastEventAt: number;
  private steps = 0;
  private edits = 0;
  private compactions = 0;
  private nudgeCount = 0;
  // Counted since the last edit or nudge.
  private windowSteps = 0;
  private windowCompactions = 0;

  constructor(cfg: Config, mode: "read" | "edit", maxTurns?: number, startedAt: number = Date.now()) {
    this.cfg = cfg;
    this.mode = mode;
    this.maxTurns = maxTurns ?? 0;
    this.startedAt = startedAt;
    this.lastEventAt = startedAt;
  }

  get counters(): TaskRecord["counters"] {
    return { steps: this.steps, edits: this.edits, compactions: this.compactions, nudges: this.nudgeCount };
  }

  observe(ev: BackendEvent, now: number): Verdict {
    this.lastEventAt = now;
    switch (ev.type) {
      case "edit":
        this.edits++;
        this.windowSteps = 0;
        this.windowCompactions = 0;
        return OK;
      case "compaction":
        this.compactions++;
        this.windowCompactions++;
        if (this.mode === "edit" && this.cfg.loopCompactions > 0 && this.windowCompactions >= this.cfg.loopCompactions) {
          return this.nudgeOrStop("loop");
        }
        return OK;
      case "step":
        this.steps++;
        this.windowSteps++;
        if (this.maxTurns > 0 && this.steps >= this.maxTurns) return { kind: "stop", reason: "max-turns" };
        if (this.mode === "edit") {
          if (this.cfg.stallSteps > 0 && this.windowSteps >= this.cfg.stallSteps) return this.nudgeOrStop("stall");
        } else if (this.cfg.readSteps > 0 && this.windowSteps >= this.cfg.readSteps) {
          return this.nudgeOrStop("read-budget");
        }
        return OK;
      default:
        return OK;
    }
  }

  /** Call after the runner has sent a nudge: counts it and restarts the windows. */
  nudged(): void {
    this.nudgeCount++;
    this.windowSteps = 0;
    this.windowCompactions = 0;
  }

  checkTime(now: number): Verdict {
    const hard = this.cfg.hardTimeoutSeconds * 1000;
    if (hard > 0 && now - this.startedAt >= hard) return { kind: "stop", reason: "timeout" };
    const idle = this.cfg.idleTimeoutSeconds * 1000;
    if (idle > 0 && now - this.lastEventAt >= idle) return { kind: "stop", reason: "idle" };
    return OK;
  }

  private nudgeOrStop(reason: "loop" | "stall" | "read-budget"): Verdict {
    if (this.nudgeCount >= this.cfg.maxNudges) return { kind: "stop", reason: STOPS[reason] };
    return { kind: "nudge", reason, message: MESSAGES[reason] };
  }
}
