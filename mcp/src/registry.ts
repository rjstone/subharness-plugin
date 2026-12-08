import { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { SHELL_MODES } from "./config.ts";
import type { ShellMode } from "./config.ts";

export type TaskStatus = "queued" | "running" | "completed" | "failed" | "interrupted" | "stopped";

export interface TaskRecord {
  id: string; // opencode session id
  description: string;
  agent: string;
  model?: string;
  cwd: string;
  mode: "read" | "edit";
  /** gitDir: the worktree's git admin dir, found at creation; git never reads the worktree's own `.git`. */
  worktree?: { path: string; branch: string; gitDir?: string; commonDir?: string; dotGit?: string };
  maxTurns?: number;
  /** Editing tasks: the shell mode their session rules last got. Older records' `editorShell` loads as sandbox/none. */
  shell?: ShellMode;
  status: TaskStatus;
  createdAt: number;
  finishedAt?: number;
  result?: string;
  error?: string;
  counters: { steps: number; edits: number; compactions: number; nudges: number };
  /** Process id of the MCP server that last wrote the record (set by upsert); absent in older files. */
  owner?: number;
  /** When the record was last written (set by upsert); merges keep the newer copy. */
  updatedAt?: number;
}

export interface RegistryOptions {
  now?: () => number;
  /** This process's id (default process.pid). */
  pid?: number;
  /** Whether a process id belongs to a running process (default: signal 0). */
  isAlive?: (pid: number) => boolean;
  /** A lock file older than this is taken to be left by a crashed process and removed (default 5 s). */
  staleLockMs?: number;
}

const DEFAULT_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const FINISHED: TaskStatus[] = ["completed", "failed", "interrupted", "stopped"];
const STATUSES: TaskStatus[] = ["queued", "running", ...FINISHED];
const COUNTERS = ["steps", "edits", "compactions", "nudges"] as const;

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** A record with the fields the tools read; anything else (a hand edit, an old or foreign file) is dropped at load. */
function validRecord(t: unknown): t is TaskRecord {
  if (!t || typeof t !== "object") return false;
  const r = t as Record<string, unknown>;
  const c = r.counters as Record<string, unknown> | undefined;
  return typeof r.id === "string" && typeof r.description === "string" && typeof r.agent === "string" &&
    typeof r.cwd === "string" && (r.mode === "read" || r.mode === "edit") && STATUSES.includes(r.status as TaskStatus) &&
    typeof r.createdAt === "number" && !!c && typeof c === "object" && COUNTERS.every((k) => typeof c[k] === "number") &&
    (r.shell === undefined || SHELL_MODES.includes(r.shell as ShellMode)) &&
    (r.worktree === undefined || (typeof r.worktree === "object" && r.worktree !== null &&
      typeof (r.worktree as Record<string, unknown>).path === "string" && typeof (r.worktree as Record<string, unknown>).branch === "string"));
}

/** Records from before shell modes: `editorShell: true` was the sandboxed shell, false or absent no shell. */
function upgrade(t: TaskRecord): TaskRecord {
  const r = t as TaskRecord & { editorShell?: unknown };
  if (r.mode === "edit" && r.shell === undefined) r.shell = r.editorShell === true ? "sandbox" : "none";
  delete r.editorShell;
  return r;
}

const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Tasks in `<stateDir>/tasks.json`. Several MCP servers (one per Claude Code window) share the file, so each record
 * names its owner (the process that last wrote it), every write reads the file, merges and writes it under an
 * exclusive lock file, and reads pick up other servers' records. A server changes another live server's records
 * only through its own runs (the tools refuse that), so a merge keeps this server's own records and the file's for
 * the rest, the newer copy winning when both have one.
 */
export class TaskRegistry {
  #file: string;
  #now: () => number;
  #pid: number;
  #isAlive: (pid: number) => boolean;
  #staleLockMs: number;
  #tasks = new Map<string, TaskRecord>();

  private constructor(file: string, o: RegistryOptions) {
    this.#file = file;
    this.#now = o.now ?? Date.now;
    this.#pid = o.pid ?? process.pid;
    this.#isAlive = o.isAlive ?? processAlive;
    this.#staleLockMs = o.staleLockMs ?? 5_000;
  }

  /** A missing, unreadable or corrupt file loads as empty; it is left alone until the next write. */
  static load(file: string, o: RegistryOptions | (() => number) = {}): TaskRegistry {
    const reg = new TaskRegistry(file, typeof o === "function" ? { now: o } : o);
    reg.#tasks = reg.#read();
    return reg;
  }

  get pid(): number {
    return this.#pid;
  }

  get(id: string): TaskRecord | undefined {
    this.#refresh();
    return this.#tasks.get(id);
  }

  list(): TaskRecord[] {
    this.#refresh();
    return this.#sorted();
  }

  /** The owner of a record is another process that is still running (its runs can't be touched from here). */
  ownedByOtherLive(rec: TaskRecord): boolean {
    return rec.owner !== undefined && rec.owner !== this.#pid && this.#isAlive(rec.owner);
  }

  /** Saves the record as this process's own. */
  upsert(rec: TaskRecord): void {
    this.#transact(() => {
      rec.owner = this.#pid;
      rec.updatedAt = Math.max(this.#now(), (rec.updatedAt ?? 0) + 1);
      this.#tasks.set(rec.id, rec);
    });
  }

  /**
   * At startup: running or queued tasks whose owner process is gone (or never recorded, or this process's id from an
   * earlier life) are marked interrupted. Returns their ids. Another live server's tasks are left alone.
   */
  markRunningInterrupted(): string[] {
    const ids: string[] = [];
    this.#transact(() => {
      const now = this.#now();
      for (const t of this.#tasks.values()) {
        if (t.status !== "running" && t.status !== "queued") continue;
        if (t.owner !== undefined && t.owner !== this.#pid && this.#isAlive(t.owner)) continue;
        this.#interrupt(t, now);
        ids.push(t.id);
      }
      return ids.length > 0;
    });
    return ids;
  }

  /**
   * While running: marks one running or queued task interrupted, as markRunningInterrupted does at startup, when
   * another process owned it and has exited (or no owner was recorded). Returns whether it did.
   */
  markOrphanInterrupted(id: string): boolean {
    let done = false;
    this.#transact(() => {
      const t = this.#tasks.get(id);
      if (!t || (t.status !== "running" && t.status !== "queued")) return false;
      if (t.owner === this.#pid || (t.owner !== undefined && this.#isAlive(t.owner))) return false;
      this.#interrupt(t, this.#now());
      done = true;
    });
    return done;
  }

  #interrupt(t: TaskRecord, now: number): void {
    t.status = "interrupted";
    t.finishedAt = now;
    t.owner = this.#pid;
    t.updatedAt = Math.max(now, (t.updatedAt ?? 0) + 1);
  }

  prune(maxAgeMs: number = DEFAULT_MAX_AGE_MS): number {
    let n = 0;
    this.#transact(() => {
      const cutoff = this.#now() - maxAgeMs;
      for (const [id, t] of this.#tasks) {
        if (FINISHED.includes(t.status) && (t.finishedAt ?? t.createdAt) < cutoff) {
          this.#tasks.delete(id);
          n++;
        }
      }
      return n > 0;
    });
    return n;
  }

  #sorted(): TaskRecord[] {
    return [...this.#tasks.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  #read(): Map<string, TaskRecord> {
    const out = new Map<string, TaskRecord>();
    try {
      const list = (JSON.parse(readFileSync(this.#file, "utf8")) as { tasks?: unknown })?.tasks;
      if (Array.isArray(list)) for (const t of list) if (validRecord(t)) out.set(t.id, upgrade(t));
    } catch {
      // missing or corrupt: empty
    }
    return out;
  }

  /**
   * The file's records, with this process's own in-memory records laid over them (the same objects, which the
   * runner keeps changing) unless the file has a newer copy written by another process.
   */
  #merge(): void {
    const disk = this.#read();
    for (const [id, mine] of this.#tasks) {
      if (mine.owner !== this.#pid) continue;
      const d = disk.get(id);
      if (!d || d.owner === this.#pid || (d.updatedAt ?? 0) <= (mine.updatedAt ?? 0)) disk.set(id, mine);
    }
    this.#tasks = disk;
  }

  #refresh(): void {
    this.#merge();
  }

  /** Lock, merge with the file, apply `change`, write if it changed something (`false` = nothing), unlock. */
  #transact(change: () => boolean | void): void {
    mkdirSync(dirname(this.#file), { recursive: true });
    const release = this.#lock();
    try {
      this.#merge();
      if (change() === false) return;
      const tmp = `${this.#file}.tmp-${this.#pid}`;
      writeFileSync(tmp, JSON.stringify({ tasks: this.#sorted() }, null, 2));
      renameSync(tmp, this.#file);
    } finally {
      release();
    }
  }

  /** An exclusive lock file next to the registry (O_EXCL); one older than staleLockMs is removed. */
  #lock(): () => void {
    const lock = `${this.#file}.lock`;
    for (let delay = 2; ; delay = Math.min(delay * 2, 50)) {
      try {
        const fd = openSync(lock, "wx");
        try { writeFileSync(fd, String(this.#pid)); } finally { closeSync(fd); }
        return () => { try { unlinkSync(lock); } catch { /* already gone */ } };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
      try {
        if (Date.now() - statSync(lock).mtimeMs > this.#staleLockMs) unlinkSync(lock);
      } catch {
        // removed meanwhile: try again
      }
      sleepSync(delay);
    }
  }
}
