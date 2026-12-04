import { homedir } from "node:os";
import { join } from "node:path";

export type ServerMode = { kind: "private" } | { kind: "shared" } | { kind: "url"; url: string };

export interface Config {
  server: ServerMode;
  opencodeBin: string;
  defaultModel?: string;
  readModel?: string;
  foregroundSeconds: number;
  idleTimeoutSeconds: number;
  hardTimeoutSeconds: number;
  loopCompactions: number;
  stallSteps: number;
  readSteps: number;
  maxNudges: number;
  maxTasks: number;
  lowPriority: boolean;
  /** Give editing agents (run with isolation) a shell. Off: opencode can't keep shell commands in the worktree. */
  editorShell: boolean;
  maxOutputChars: number;
  /** Limit for each request to opencode's HTTP API (not the event stream), in ms. */
  httpTimeoutMs: number;
  /** Allow `/`, the home directory or an ancestor of it as a task's project directory. */
  allowBroadDir: boolean;
  preferredProviders: string[];
  /** Extra variables passed to the private opencode server: exact names, or a prefix ending in `*`. */
  passEnv: string[];
  stateDir: string;
  /** Tool shape or harness name (SUBHARNESS_CLIENT_TYPE); unset: detected. */
  clientType?: string;
}

type Env = Record<string, string | undefined>;

function str(env: Env, name: string): string | undefined {
  const v = env[name];
  return v === undefined || v.trim() === "" ? undefined : v.trim();
}

function int(env: Env, name: string, def: number): number {
  const v = str(env, name);
  if (v === undefined) return def;
  if (!/^\d+$/.test(v)) throw new Error(`${name} must be a non-negative integer, got "${v}"`);
  return Number(v);
}

function positive(env: Env, name: string, def: number): number {
  const n = int(env, name, def);
  if (n === 0) throw new Error(`${name} must be a positive integer, got "0"`);
  return n;
}

function bool(env: Env, name: string, def: boolean): boolean {
  const v = str(env, name);
  if (v === undefined) return def;
  const l = v.toLowerCase();
  if (l === "true" || l === "1") return true;
  if (l === "false" || l === "0") return false;
  throw new Error(`${name} must be true, false, 1 or 0, got "${v}"`);
}

function server(env: Env): ServerMode {
  const v = str(env, "SUBHARNESS_SERVER");
  if (v === undefined || v === "private") return { kind: "private" };
  if (v === "shared") return { kind: "shared" };
  if (/^https?:\/\/\S+$/i.test(v)) return { kind: "url", url: v };
  throw new Error(`SUBHARNESS_SERVER must be "private", "shared" or an http(s) URL, got "${v}"`);
}

function stateDir(env: Env, platform: NodeJS.Platform, home: string): string {
  const v = str(env, "SUBHARNESS_STATE_DIR");
  if (v !== undefined && !v.includes("${")) return v;
  if (platform === "win32") {
    const base = str(env, "LOCALAPPDATA") ?? `${home}\\AppData\\Local`;
    return `${base.replace(/[\\/]+$/, "")}\\subharness`;
  }
  const xdg = str(env, "XDG_STATE_HOME");
  return xdg ? join(xdg, "subharness") : join(home, ".local", "state", "subharness");
}

function passEnv(env: Env): string[] {
  const list = (str(env, "SUBHARNESS_PASS_ENV") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  for (const n of list) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*\*?$/.test(n)) {
      throw new Error(`SUBHARNESS_PASS_ENV must list variable names, each optionally ending in *, got "${n}"`);
    }
  }
  return list;
}

export function loadConfig(
  env: Env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): Config {
  return {
    server: server(env),
    opencodeBin: str(env, "SUBHARNESS_OPENCODE_BIN") ?? "opencode",
    defaultModel: str(env, "SUBHARNESS_MODEL"),
    readModel: str(env, "SUBHARNESS_READ_MODEL"),
    foregroundSeconds: int(env, "SUBHARNESS_FOREGROUND_SECONDS", 45),
    idleTimeoutSeconds: int(env, "SUBHARNESS_IDLE_TIMEOUT", 900),
    hardTimeoutSeconds: int(env, "SUBHARNESS_TIMEOUT", 0),
    loopCompactions: int(env, "SUBHARNESS_LOOP_COMPACTIONS", 2),
    stallSteps: int(env, "SUBHARNESS_STALL_STEPS", 40),
    readSteps: int(env, "SUBHARNESS_READ_STEPS", 30),
    maxNudges: int(env, "SUBHARNESS_MAX_NUDGES", 4),
    maxTasks: int(env, "SUBHARNESS_MAX_TASKS", 4),
    lowPriority: bool(env, "SUBHARNESS_LOW_PRIORITY", true),
    editorShell: bool(env, "SUBHARNESS_EDITOR_SHELL", false),
    maxOutputChars: int(env, "SUBHARNESS_MAX_OUTPUT", 40000),
    httpTimeoutMs: positive(env, "SUBHARNESS_HTTP_TIMEOUT_MS", 60_000),
    allowBroadDir: bool(env, "SUBHARNESS_ALLOW_BROAD_DIR", false),
    preferredProviders: (str(env, "SUBHARNESS_PREFERRED_PROVIDERS") ?? "")
      .split(",").map((s) => s.trim()).filter(Boolean),
    passEnv: passEnv(env),
    stateDir: stateDir(env, platform, home),
    clientType: str(env, "SUBHARNESS_CLIENT_TYPE"),
  };
}
