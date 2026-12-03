import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type TaskStatus = "queued" | "running" | "completed" | "failed" | "interrupted" | "stopped";

export interface TaskRecord {
  id: string; // opencode session id
  description: string;
  agent: string;
  model?: string;
  cwd: string;
  mode: "read" | "edit";
  /** gitDir: the worktree's git admin dir, found at creation; git never reads the worktree's own `.git`. */
  worktree?: { path: string; branch: string; gitDir?: string; dotGit?: string };
  maxTurns?: number;
  status: TaskStatus;
  createdAt: number;
  finishedAt?: number;
  result?: string;
  error?: string;
  counters: { steps: number; edits: number; compactions: number; nudges: number };
}

const DEFAULT_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const FINISHED: TaskStatus[] = ["completed", "failed", "interrupted", "stopped"];

export class TaskRegistry {
  #file: string;
  #now: () => number;
  #tasks = new Map<string, TaskRecord>();

  private constructor(file: string, now: () => number) {
    this.#file = file;
    this.#now = now;
  }

  // A missing, unreadable or corrupt file loads as empty; it is left alone until the next save.
  static load(file: string, now: () => number = Date.now): TaskRegistry {
    const reg = new TaskRegistry(file, now);
    try {
      const data: unknown = JSON.parse(readFileSync(file, "utf8"));
      const list = (data as { tasks?: unknown })?.tasks;
      if (Array.isArray(list)) {
        for (const t of list) {
          if (t && typeof t === "object" && typeof (t as TaskRecord).id === "string") {
            reg.#tasks.set((t as TaskRecord).id, t as TaskRecord);
          }
        }
      }
    } catch {
      // empty registry
    }
    return reg;
  }

  get(id: string): TaskRecord | undefined {
    return this.#tasks.get(id);
  }

  upsert(rec: TaskRecord): void {
    this.#tasks.set(rec.id, rec);
    this.#save();
  }

  list(): TaskRecord[] {
    return [...this.#tasks.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  markRunningInterrupted(): number {
    let n = 0;
    const now = this.#now();
    for (const t of this.#tasks.values()) {
      if (t.status === "running" || t.status === "queued") {
        t.status = "interrupted";
        t.finishedAt = now;
        n++;
      }
    }
    if (n > 0) this.#save();
    return n;
  }

  prune(maxAgeMs: number = DEFAULT_MAX_AGE_MS): number {
    const cutoff = this.#now() - maxAgeMs;
    let n = 0;
    for (const [id, t] of this.#tasks) {
      if (FINISHED.includes(t.status) && (t.finishedAt ?? t.createdAt) < cutoff) {
        this.#tasks.delete(id);
        n++;
      }
    }
    if (n > 0) this.#save();
    return n;
  }

  #save(): void {
    mkdirSync(dirname(this.#file), { recursive: true });
    const tmp = `${this.#file}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify({ tasks: this.list() }, null, 2));
    renameSync(tmp, this.#file);
  }
}
