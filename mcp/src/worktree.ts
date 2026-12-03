// Git worktrees for editing subagents: each task works on its own branch in <stateDir>/worktrees/<taskId>.
import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

function git(dir: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("git", ["-C", dir, ...args], { maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`git ${args[0]} failed: ${String(stderr).trim() || err.message}`));
      else resolve(stdout);
    });
  });
}

export async function isGitWorkTree(dir: string): Promise<boolean> {
  try {
    return (await git(dir, ["rev-parse", "--is-inside-work-tree"])).trim() === "true";
  } catch {
    return false;
  }
}

export async function createWorktree(repoDir: string, stateDir: string, taskId: string): Promise<{ path: string; branch: string }> {
  const branch = `subharness/${taskId.slice(0, 12)}`;
  const path = join(stateDir, "worktrees", taskId);
  let exists = true;
  try {
    await git(repoDir, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
  } catch {
    exists = false;
  }
  if (exists) throw new Error(`branch ${branch} already exists in ${repoDir}; not overwriting it`);
  mkdirSync(join(stateDir, "worktrees"), { recursive: true });
  await git(repoDir, ["worktree", "add", "-b", branch, path, "HEAD"]);
  return { path, branch };
}

// Repo-relative paths of modified, added and untracked files, sorted and de-duplicated.
export async function changedFiles(worktreePath: string): Promise<string[]> {
  const out = await git(worktreePath, ["status", "--porcelain", "-z", "--untracked-files=all"]);
  const files = new Set<string>();
  const parts = out.split("\0").filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const code = parts[i].slice(0, 2);
    files.add(parts[i].slice(3));
    if (code[0] === "R" || code[0] === "C") i++; // the next entry is the rename source
  }
  return [...files].sort();
}
