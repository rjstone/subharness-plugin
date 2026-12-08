// The opencode-sandbox plugin's config file (OPENCODE_SANDBOX_CONFIG_PATH), the extra
// git paths a worktree needs, and a probe for whether the sandbox can work here.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Config } from "./config.ts";

export function sandboxFilePath(cfg: Config): string {
  return join(cfg.dirs.state, "sandbox.json");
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
  const fs = isObj(u.filesystem) ? u.filesystem : {};
  const userWrite = Array.isArray(fs.allowWrite) ? (fs.allowWrite as string[]) : [];
  return {
    mode: "permissive",
    ...u,
    filesystem: { ...fs, allowWrite: [".", ...userWrite, ...extraWrite] },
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

/** Owns <state>/sandbox.json: the set of extra write paths, rewritten atomically on each change. */
export class SandboxFile {
  private cfg: Config;
  private paths: string[] = [];
  private chain: Promise<void> = Promise.resolve();
  constructor(cfg: Config) {
    this.cfg = cfg;
  }
  add(paths: string[]): Promise<void> {
    return this.queue(() => { for (const p of paths) if (!this.paths.includes(p)) this.paths.push(p); });
  }
  remove(paths: string[]): Promise<void> {
    return this.queue(() => { this.paths = this.paths.filter((p) => !paths.includes(p)); });
  }
  private queue(change: () => void): Promise<void> {
    const run = this.chain.then(() => {
      change();
      this.write();
    });
    this.chain = run.catch(() => {});
    return run;
  }
  private write(): void {
    const file = sandboxFilePath(this.cfg);
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(buildSandboxConfig(readUser(this.cfg), this.paths), null, 2) + "\n");
    renameSync(tmp, file);
  }
}

export type SandboxStatus =
  | { state: "active" }
  | { state: "unavailable"; why: string }
  | { state: "not-loaded"; why: string };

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
