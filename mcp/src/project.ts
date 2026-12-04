// Picks the directory a task works in: the cwd argument, else the first usable MCP root, else the process cwd.
import { realpathSync, statSync } from "node:fs";
import { parse, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function rootPath(uri: string): string | undefined {
  try {
    const u = new URL(uri);
    return u.protocol === "file:" ? fileURLToPath(u) : undefined;
  } catch {
    return undefined;
  }
}

export function resolveProjectDir(argCwd: string | undefined, roots: string[], processCwd: string): string | undefined {
  const candidates = [argCwd, ...roots.map(rootPath), processCwd];
  return candidates.find((p): p is string => typeof p === "string" && p !== "" && isDir(p));
}

function real(p: string): string | undefined {
  try {
    return realpathSync(p);
  } catch {
    return undefined;
  }
}

/**
 * Why `dir` is too broad to be a project directory, or undefined when it is fine: `/` (or a drive root), a home
 * directory, or a folder above one. A subagent there could read or search the user's whole home (keys, other
 * projects). Paths are compared after realpath; `homes` are os.homedir() and $HOME (missing ones are skipped).
 */
export function broadDirProblem(dir: string, homes: (string | undefined)[]): string | undefined {
  const d = real(dir) ?? resolve(dir);
  const why = (what: string) =>
    `project directory ${dir} is too broad (${what}): a subagent there could read your whole home folder. ` +
    "Pass a project folder as cwd, or set SUBHARNESS_ALLOW_BROAD_DIR=true to allow it";
  if (parse(d).root === d) return why("the file system root");
  for (const h of homes) {
    if (!h) continue;
    const home = real(h);
    if (!home) continue;
    if (home === d) return why("your home directory");
    if (home.startsWith(d.endsWith(sep) ? d : d + sep)) return why("a folder above your home directory");
  }
  return undefined;
}
