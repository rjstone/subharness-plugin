// Spawning a long-lived helper server at low priority in its own process group, and killing
// that group. Linux and macOS go through `nice -n 19`; Windows spawns directly.
import { spawn } from "node:child_process";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

export type SpawnFn = typeof spawn;

export interface GroupOptions {
  env: NodeJS.ProcessEnv;
  cwd?: string;
  lowPriority: boolean;
  spawnImpl?: SpawnFn;
  platform?: NodeJS.Platform;
}

const isWin = (p: NodeJS.Platform) => p === "win32";

/** Starts `bin args` detached in its own process group, through `nice -n 19` when lowPriority. */
export function spawnGroup(bin: string, args: string[], o: GroupOptions): ChildProcess {
  const platform = o.platform ?? process.platform;
  const sp = o.spawnImpl ?? spawn;
  const opts: SpawnOptions = {
    env: o.env,
    cwd: o.cwd,
    stdio: ["ignore", "pipe", "pipe"],
    detached: !isWin(platform),
    windowsHide: true,
  };
  if (o.lowPriority && !isWin(platform)) return sp("nice", ["-n", "19", bin, ...args], opts);
  return sp(bin, args, opts);
}

export const hasExited = (c: ChildProcess) => c.exitCode !== null || c.signalCode !== null;

/** Resolves when the child has exited (at once if it already has). */
export function exited(c: ChildProcess): Promise<void> {
  if (hasExited(c)) return Promise.resolve();
  return new Promise((resolve) => c.once("exit", () => resolve()));
}

function signalGroup(c: ChildProcess, sig: NodeJS.Signals, platform: NodeJS.Platform): void {
  if (c.pid === undefined) return;
  try {
    if (isWin(platform)) c.kill(sig);
    else process.kill(-c.pid, sig);
  } catch {
    try { c.kill(sig); } catch { /* already gone */ }
  }
}

/** SIGTERM to the group, SIGKILL after graceMs; resolves only once the child has exited. */
export async function killGroup(c: ChildProcess, graceMs = 3000, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (c.pid === undefined) return; // never started (spawn error)
  if (!hasExited(c)) {
    signalGroup(c, "SIGTERM", platform);
    let timer: NodeJS.Timeout | undefined;
    const forced = new Promise<void>((r) => { timer = setTimeout(() => { signalGroup(c, "SIGKILL", platform); r(); }, graceMs); });
    await Promise.race([exited(c), forced]);
    clearTimeout(timer);
    await exited(c);
  }
  // The leader may exit before its children: sweep what is left of the group.
  if (!isWin(platform)) { try { process.kill(-c.pid, "SIGKILL"); } catch { /* group empty */ } }
}

/** Synchronous last-resort kill, for process "exit" handlers. */
export function killGroupNow(c: ChildProcess, platform: NodeJS.Platform = process.platform): void {
  signalGroup(c, "SIGKILL", platform);
}

/** True if `bin` names an executable file, directly or on PATH. */
export function findExecutable(bin: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean {
  const ok = (p: string) => {
    try {
      if (!statSync(p).isFile()) return false;
      if (!isWin(platform)) accessSync(p, constants.X_OK);
      return true;
    } catch { return false; }
  };
  if (isAbsolute(bin) || bin.includes("/") || (isWin(platform) && bin.includes("\\"))) return ok(bin);
  const exts = isWin(platform) ? ["", ...(env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";")] : [""];
  for (const dir of (env.PATH ?? env.Path ?? "").split(delimiter)) {
    if (!dir) continue;
    for (const e of exts) if (ok(join(dir, bin + e))) return true;
  }
  return false;
}
