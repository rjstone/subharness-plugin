// The opencode-sandbox plugin's config file (OPENCODE_SANDBOX_CONFIG_PATH), the extra
// git paths a worktree needs, and a probe for whether the sandbox can work here.
import { spawnSync } from "node:child_process";
import { accessSync, constants, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import type { Config } from "./config.ts";

/** One file per MCP process (each runs its own private server), so processes never erase each other's entries. */
export function sandboxFilePath(cfg: Config, id: string = String(process.pid)): string {
  return join(cfg.dirs.state, "sandbox", `${id}.json`);
}

/** Delete per-process files whose pid is dead; non-numeric names are left alone. */
export function sweepSandboxFiles(cfg: Config, isAlive: (pid: number) => boolean): void {
  const dir = dirname(sandboxFilePath(cfg, "0"));
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const n of names) {
    const m = /^(\d+)\.json$/.exec(n);
    if (m && !isAlive(Number(m[1]))) rmSync(join(dir, n), { force: true });
  }
}

/** Git paths a subagent in a worktree must write: its worktree admin dir, objects, our branches, reflogs. */
export function worktreeGitPaths(commonDir: string, worktreeId: string): string[] {
  return [
    join(commonDir, "worktrees", worktreeId),
    join(commonDir, "objects"),
    join(commonDir, "refs", "heads", "subharness"),
    join(commonDir, "logs"),
  ];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Our defaults, shallow-merged under the user's file per top-level key (arrays replaced).
 * filesystem.allowWrite replaces the plugin's default write area, so it starts with "."
 * (the session's directory) and then the user's entries and ours.
 */
export function buildSandboxConfig(user: Obj | undefined, extraWrite: string[]): Obj {
  const u = user ?? {};
  if (u.filesystem !== undefined && !isObj(u.filesystem)) {
    throw new Error("sandbox.json (user override): \"filesystem\" must be an object");
  }
  const fs: Obj = (u.filesystem as Obj | undefined) ?? {};
  const w = fs.allowWrite;
  if (w !== undefined && !(Array.isArray(w) && w.every((x) => typeof x === "string"))) {
    throw new Error("sandbox.json (user override): \"filesystem.allowWrite\" must be an array of strings");
  }
  const userWrite = (w as string[] | undefined) ?? [];
  return {
    mode: "permissive",
    ...u,
    filesystem: { ...fs, allowWrite: [...new Set([".", ...userWrite, ...extraWrite])] },
  };
}

function readUser(cfg: Config): Obj | undefined {
  const file = join(cfg.dirs.config, "sandbox.json");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`cannot read ${file}: ${(e as Error).message}`);
  }
  try {
    const v = JSON.parse(text);
    if (!isObj(v)) throw new Error("not a JSON object");
    return v;
  } catch (e) {
    throw new Error(`${file} is not valid sandbox config: ${(e as Error).message}`);
  }
}

/** Owns this process's sandbox file: the set of extra write paths, rewritten atomically on each change. */
export class SandboxFile {
  private cfg: Config;
  private id: string;
  private paths: string[] = [];
  private chain: Promise<void> = Promise.resolve();
  constructor(cfg: Config, id: string = String(process.pid)) {
    this.cfg = cfg;
    this.id = id;
  }
  add(paths: string[]): Promise<void> {
    return this.queue((cur) => [...cur, ...paths.filter((p) => !cur.includes(p))]);
  }
  remove(paths: string[]): Promise<void> {
    return this.queue((cur) => cur.filter((p) => !paths.includes(p)));
  }
  /** Wait for pending writes, then delete the file. */
  dispose(): Promise<void> {
    const run = this.chain.then(() => rmSync(sandboxFilePath(this.cfg, this.id), { force: true }));
    this.chain = run.catch(() => {});
    return run;
  }
  private queue(change: (cur: string[]) => string[]): Promise<void> {
    const run = this.chain.then(() => {
      const next = change(this.paths);
      this.write(next);
      this.paths = next; // only after the rename succeeded
    });
    this.chain = run.catch(() => {});
    return run;
  }
  private write(paths: string[]): void {
    const file = sandboxFilePath(this.cfg, this.id);
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(buildSandboxConfig(readUser(this.cfg), paths), null, 2) + "\n");
      renameSync(tmp, file);
    } finally {
      rmSync(tmp, { force: true });
    }
  }
}

export type SandboxStatus =
  | { state: "active" }
  | { state: "unavailable"; why: string }
  | { state: "not-loaded"; why: string; /** The shell runs unconfined (the plugin was expected but failed to load). */ unconfined?: boolean };

export function sandboxStatus(o: {
  platform: NodeJS.Platform;
  which: (b: string) => string | undefined;
  run: (cmd: string, args: string[]) => number;
  serverKind: "private" | "shared" | "url";
}): SandboxStatus {
  if (o.serverKind !== "private") {
    return { state: "not-loaded", why: "the sandbox plugin is only loaded into the private opencode server; this server is used as configured" };
  }
  if (o.platform === "win32") return { state: "unavailable", why: "Windows has no sandbox support" };
  if (o.platform === "darwin") {
    return o.which("sandbox-exec")
      ? { state: "active" }
      : { state: "unavailable", why: "sandbox-exec was not found on PATH" };
  }
  if (!o.which("bwrap")) return { state: "unavailable", why: "bwrap (bubblewrap) was not found on PATH" };
  if (!o.which("socat")) {
    return { state: "unavailable", why: "socat was not found on PATH; without it the sandbox silently runs unsandboxed" };
  }
  if (o.run("bwrap", ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--", "true"]) !== 0) {
    return { state: "unavailable", why: "bwrap cannot create a sandbox here (user namespaces may be disabled, or blocked by AppArmor)" };
  }
  return { state: "active" };
}

/** The first executable named `b` on PATH. */
export function whichOnPath(b: string, path: string = process.env.PATH ?? ""): string | undefined {
  for (const dir of path.split(delimiter).filter(Boolean)) {
    const f = join(dir, b);
    try {
      accessSync(f, constants.X_OK);
      return f;
    } catch { /* next */ }
  }
  return undefined;
}

const statusCache = new Map<string, SandboxStatus>();

/** sandboxStatus for this machine, probed once per process and server kind. */
export function hostSandboxStatus(serverKind: "private" | "shared" | "url"): SandboxStatus {
  let s = statusCache.get(serverKind);
  if (!s) {
    s = sandboxStatus({
      platform: process.platform,
      which: (b) => whichOnPath(b),
      run: (cmd, args) => spawnSync(cmd, args, { stdio: "ignore", timeout: 10_000 }).status ?? 1,
      serverKind,
    });
    statusCache.set(serverKind, s);
  }
  return s;
}

/** What opencode's plugin list says about the sandbox plugin. `pending`: installed, not yet used (it loads on the first shell call). */
export type PluginLoad = { state: "loaded" } | { state: "pending" } | { state: "failed"; why: string };

const SANDBOX_PLUGIN = "opencode-sandbox";

/**
 * Decides from the entries of opencode's `GET /api/plugin` (checked with 2.4.5: a loaded plugin is listed with its
 * `id` and `source.target`, status `active`, only after its first use; a plugin that failed to install or load is
 * listed with status `failed` as soon as the location loads) and from whether the package is in the install cache.
 */
export function pluginLoadState(entries: unknown[], installed: boolean): PluginLoad {
  const mine = entries.filter((e): e is Obj => {
    if (!isObj(e)) return false;
    const src = isObj(e.source) ? e.source : {};
    return e.id === SANDBOX_PLUGIN || src.target === SANDBOX_PLUGIN;
  });
  const status = (e: Obj) => (isObj(e.state) ? e.state : {});
  if (mine.some((e) => status(e).status === "active")) return { state: "loaded" };
  const failed = mine.find((e) => status(e).status === "failed");
  const note = installed ? "" : `; the package is not installed (is npm reachable?)`;
  if (failed) {
    const err = typeof status(failed).error === "string" ? String(status(failed).error) : "load error";
    return { state: "failed", why: `opencode could not load the ${SANDBOX_PLUGIN} plugin (${err})${note}` };
  }
  if (!installed) return { state: "failed", why: `the ${SANDBOX_PLUGIN} plugin is not installed (is npm reachable?)` };
  return { state: "pending" };
}

/** The sandbox status with the plugin check applied: an active host whose plugin failed to load is not sandboxed. */
export function applyPluginState(host: SandboxStatus, plugin: PluginLoad | undefined): SandboxStatus {
  if (host.state === "active" && plugin?.state === "failed") return { state: "not-loaded", why: plugin.why, unconfined: true };
  return host;
}

/** Whether the plugin's package is in opencode's npm cache under `cacheHome` (a failed install leaves only an empty folder). */
export function sandboxPluginInstalled(cacheHome: string): boolean {
  const dir = join(cacheHome, "opencode", "npm", `${SANDBOX_PLUGIN}@latest`);
  let subs: string[];
  try { subs = readdirSync(dir); } catch { return false; }
  return subs.some((s) => {
    try { accessSync(join(dir, s, "node_modules", SANDBOX_PLUGIN, "package.json"), constants.R_OK); return true; } catch { return false; }
  });
}
