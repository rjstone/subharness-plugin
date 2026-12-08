import { homedir } from "node:os";
import { join, win32 } from "node:path";

export type ServerMode = { kind: "private" } | { kind: "shared" } | { kind: "url"; url: string };

export type ShellMode = "none" | "sandbox" | "allowlist" | "unsandboxed";
export const SHELL_MODES: readonly ShellMode[] = ["none", "sandbox", "allowlist", "unsandboxed"];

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
  /** Shell modes an agent may ask for (SUBHARNESS_SHELL_MODES). */
  shellModes: ShellMode[];
  /** Command patterns the `allowlist` mode adds (SUBHARNESS_SHELL_ALLOW). */
  shellAllow: string[];
  /** SUBHARNESS_EDITOR_SHELL is set (the older setting, to be reported as legacy). */
  legacyEditorShell: boolean;
  maxOutputChars: number;
  /** Limit for each request to opencode's HTTP API (not the event stream), in ms. */
  httpTimeoutMs: number;
  /** Allow `/`, the home directory or an ancestor of it as a task's project directory. */
  allowBroadDir: boolean;
  preferredProviders: string[];
  /** Extra variables passed to the private opencode server: exact names, or a prefix ending in `*`. */
  passEnv: string[];
  /** Equals `dirs.state`. */
  stateDir: string;
  dirs: Dirs;
  /** SUBHARNESS_STATE_DIR was set (so a terminal command must name it too). */
  stateDirSet: boolean;
  /** An older state folder (the harness's plugin data folder), checked only to tell the user what is left there. */
  legacyDir?: string;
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

/** XDG folders handed to the private opencode server (opencode appends `opencode` to each). */
export interface ServerDirs { XDG_DATA_HOME: string; XDG_STATE_HOME: string; XDG_CACHE_HOME: string }

/** Where subharness keeps things: `state` (tasks.json), `config` (the private server's opencode.json) and the server's folders. */
export interface Dirs { state: string; config: string; server: ServerDirs }

/**
 * Folders named `subharness` beside opencode's own. SUBHARNESS_STATE_DIR (unless it is an unexpanded `${...}`)
 * puts everything under it instead.
 */
export function subharnessDirs(env: Env, platform: NodeJS.Platform, home: string): Dirs {
  const v = str(env, "SUBHARNESS_STATE_DIR");
  const win = platform === "win32";
  const j = win ? win32.join : join;
  if (v !== undefined && !v.includes("${")) {
    return { state: v, config: j(v, "config"), server: { XDG_DATA_HOME: j(v, "opencode", "data"), XDG_STATE_HOME: j(v, "opencode", "state"), XDG_CACHE_HOME: j(v, "opencode", "cache") } };
  }
  if (win) {
    const local = j(str(env, "LOCALAPPDATA") ?? j(home, "AppData", "Local"), "subharness");
    const roaming = j(str(env, "APPDATA") ?? j(home, "AppData", "Roaming"), "subharness");
    return { state: local, config: roaming, server: { XDG_DATA_HOME: j(local, "opencode", "data"), XDG_STATE_HOME: j(local, "opencode", "state"), XDG_CACHE_HOME: j(local, "opencode", "cache") } };
  }
  const base = (name: string, ...dflt: string[]) => join(str(env, name) ?? join(home, ...dflt), "subharness");
  const state = base("XDG_STATE_HOME", ".local", "state");
  return {
    state, config: base("XDG_CONFIG_HOME", ".config"),
    server: { XDG_DATA_HOME: base("XDG_DATA_HOME", ".local", "share"), XDG_STATE_HOME: state, XDG_CACHE_HOME: base("XDG_CACHE_HOME", ".cache") },
  };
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

function shellModes(env: Env): ShellMode[] {
  const v = str(env, "SUBHARNESS_SHELL_MODES");
  if (v === undefined) return ["none", "sandbox", "allowlist"];
  const list = v.split(",").map((s) => s.trim()).filter(Boolean);
  for (const m of list) {
    if (!(SHELL_MODES as readonly string[]).includes(m)) {
      throw new Error(`SUBHARNESS_SHELL_MODES must list modes from ${SHELL_MODES.join(", ")}, got "${m}"`);
    }
  }
  return list as ShellMode[];
}

export function loadConfig(
  env: Env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): Config {
  const dirs = subharnessDirs(env, platform, home);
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
    shellModes: shellModes(env),
    shellAllow: (str(env, "SUBHARNESS_SHELL_ALLOW") ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    legacyEditorShell: str(env, "SUBHARNESS_EDITOR_SHELL") !== undefined,
    maxOutputChars: int(env, "SUBHARNESS_MAX_OUTPUT", 40000),
    httpTimeoutMs: positive(env, "SUBHARNESS_HTTP_TIMEOUT_MS", 60_000),
    allowBroadDir: bool(env, "SUBHARNESS_ALLOW_BROAD_DIR", false),
    preferredProviders: (str(env, "SUBHARNESS_PREFERRED_PROVIDERS") ?? "")
      .split(",").map((s) => s.trim()).filter(Boolean),
    passEnv: passEnv(env),
    stateDir: dirs.state,
    dirs,
    stateDirSet: ((v) => v !== undefined && !v.includes("${"))(str(env, "SUBHARNESS_STATE_DIR")),
    legacyDir: ((v) => (v && !v.includes("${") ? v : undefined))(str(env, "SUBHARNESS_LEGACY_DIR")),
    clientType: str(env, "SUBHARNESS_CLIENT_TYPE"),
  };
}
