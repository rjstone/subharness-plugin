// Git worktrees for editing subagents: each task works on its own branch in <stateDir>/worktrees/<taskId>.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readlinkSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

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

/** Removes a worktree made by createWorktree (changes and all) and deletes its branch. */
export async function removeWorktree(repoDir: string, wt: { path: string; branch: string }): Promise<void> {
  await git(repoDir, ["worktree", "remove", "--force", wt.path]);
  await git(repoDir, ["branch", "-D", wt.branch]);
}

/** The real path `p` stands for: the nearest existing ancestor resolved, the missing rest appended. */
function realOrNearest(p: string): string {
  let head = p;
  const rest: string[] = [];
  while (!existsSync(head)) {
    const up = dirname(head);
    if (up === head) break;
    rest.unshift(head.slice(up.length).replace(/^[\\/]+/, ""));
    head = up;
  }
  return join(realpathSync(head), ...rest);
}

/**
 * Tracked symlinks (git mode 120000) of a worktree whose target lies outside it, or can't be resolved (a loop),
 * as repo-relative paths, sorted. opencode's outside-directory check does not follow symlinks, so a link like
 * this would let an isolated agent write outside its worktree.
 */
export async function outwardSymlinks(worktreePath: string): Promise<string[]> {
  const root = realpathSync(worktreePath);
  const out = await git(worktreePath, ["ls-files", "-s", "-z"]);
  const bad: string[] = [];
  for (const entry of out.split("\0")) {
    const tab = entry.indexOf("\t");
    if (tab < 0 || !entry.startsWith("120000 ")) continue;
    const rel = entry.slice(tab + 1);
    const link = join(root, rel);
    let target: string;
    try {
      target = realpathSync(link); // the kernel's answer when the target exists
    } catch (e) {
      try {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
        target = realOrNearest(resolve(dirname(link), readlinkSync(link))); // dangling: where it would point
      } catch {
        bad.push(rel);
        continue;
      }
    }
    const r = relative(root, target);
    if (r === ".." || r.startsWith(`..${"/"}`) || r.startsWith("..\\") || isAbsolute(r)) bad.push(rel);
  }
  return bad.sort();
}
