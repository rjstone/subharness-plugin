// Picks the directory a task works in: the cwd argument, else the first usable MCP root, else the process cwd.
import { statSync } from "node:fs";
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
