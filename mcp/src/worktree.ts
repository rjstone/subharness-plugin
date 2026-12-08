// Git worktrees for editing subagents: each task works on its own branch in <repo>/.subharness/worktrees/<taskId>,
// where the user sees them; `.subharness/` goes in the repo's local exclude file (never .gitignore).
import { execFile } from "node:child_process";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";

const devNull = process.platform === "win32" ? "NUL" : "/dev/null";

function git(dir: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    const o = { maxBuffer: 64 * 1024 * 1024, ...(env ? { env: { ...process.env, ...env } } : {}) };
    execFile("git", ["-C", dir, ...args], o, (err, stdout, stderr) => {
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

/** A worktree subharness made: its folder, branch and the git admin dir that git uses for it. */
export interface Worktree {
  path: string;
  branch: string;
  /** `<common git dir>/worktrees/<name>`, found when the worktree was made (never from its `.git` file). */
  gitDir: string;
  /** The repo's common git dir (realpath); the sandbox needs write access to parts of it. */
  commonDir: string;
  /** The worktree's `.git` file as git wrote it (base64), to detect and undo changes by the agent. */
  dotGit: string;
}

/** True for a `.subharness/worktrees/<id>` folder or anything below it. */
export function isSubharnessWorktreePath(p: string): boolean {
  const parts = resolve(p).split(/[\\/]+/);
  for (let i = 0; i + 2 < parts.length; i++) if (parts[i] === ".subharness" && parts[i + 1] === "worktrees" && parts[i + 2]) return true;
  return false;
}

/** Adds `.subharness/` to `<common>/info/exclude` unless a line there already names it. */
export function ensureExcluded(common: string): void {
  const file = join(common, "info", "exclude");
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (text.split(/\r?\n/).some((l) => /^\/?\.subharness\/?$/.test(l.trim()))) return;
  mkdirSync(join(common, "info"), { recursive: true });
  appendFileSync(file, `${text && !text.endsWith("\n") ? "\n" : ""}.subharness/\n`);
}

export async function createWorktree(
  repoDir: string, taskId: string, o: { adminDir?: (common: string, path: string) => string } = {},
): Promise<Worktree> {
  const branch = `subharness/${taskId.slice(0, 12)}`;
  const top = realpathSync((await git(repoDir, ["rev-parse", "--show-toplevel"])).trim());
  const base = join(top, ".subharness", "worktrees");
  const path = join(base, taskId);
  let exists = true;
  try {
    await git(repoDir, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
  } catch {
    exists = false;
  }
  if (exists) throw new Error(`branch ${branch} already exists in ${repoDir}; not overwriting it`);
  const common = realpathSync(resolve(repoDir, (await git(repoDir, ["rev-parse", "--git-common-dir"])).trim()));
  ensureExcluded(common);
  mkdirSync(base, { recursive: true });
  await git(repoDir, ["worktree", "add", "-b", branch, path, "HEAD"]);
  try {
    const gitDir = (o.adminDir ?? adminDir)(common, path);
    const dotGit = readFileSync(join(path, ".git")).toString("base64");
    return { path, branch, gitDir, commonDir: common, dotGit };
  } catch (e) {
    await removeWorktree(repoDir, { path, branch }).catch(() => {});
    throw e;
  }
}

/**
 * Checks the worktree's `.git` is still the regular file git wrote (lstat: not a symlink or folder, same bytes).
 * If not, replaces whatever is there with the original and returns true; returns false when it was intact.
 */
export function restoreDotGit(wt: { path: string; dotGit: string }): boolean {
  const file = join(wt.path, ".git");
  const original = Buffer.from(wt.dotGit, "base64");
  try {
    if (lstatSync(file).isFile() && readFileSync(file).equals(original)) return false;
  } catch { /* missing or unreadable: restore */ }
  rmSync(file, { recursive: true, force: true }); // a symlink is removed itself, never followed
  writeFileSync(file, original, { flag: "wx" });
  return true;
}

/** The admin dir under `<common>/worktrees/` whose `gitdir` file names `path`'s .git (read outside the worktree). */
function adminDir(common: string, path: string): string {
  const want = new Set([join(path, ".git"), join(realpathSync(path), ".git")]);
  const base = join(common, "worktrees");
  const names = readdirSync(base);
  const guess = basename(path);
  for (const name of [guess, ...names.filter((n) => n !== guess)]) {
    try {
      if (want.has(readFileSync(join(base, name, "gitdir"), "utf8").trim())) return join(base, name);
    } catch { /* not this one */ }
  }
  throw new Error(`could not find the git admin dir of worktree ${path} under ${base}`);
}

/**
 * Runs git on a worktree without trusting anything inside it: explicit --git-dir and --work-tree (its `.git`
 * file is never read; an agent may have replaced it), no fsmonitor, hooks or untracked cache, no system config,
 * no prompts, and no GIT_* variables inherited from our environment.
 */
function worktreeGit(wt: { path: string; gitDir: string }, args: string[]): Promise<string> {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith("GIT_")) env[k] = v;
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_TERMINAL_PROMPT = "0";
  const full = [
    `--git-dir=${wt.gitDir}`, `--work-tree=${wt.path}`,
    "-c", "core.fsmonitor=false", "-c", `core.hooksPath=${devNull}`, "-c", "core.untrackedCache=false",
    ...args,
  ];
  return new Promise((ok, fail) => {
    execFile("git", full, { cwd: wt.gitDir, env, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) fail(new Error(`git ${args[0]} failed: ${String(stderr).trim() || err.message}`));
      else ok(stdout);
    });
  });
}

// Repo-relative paths of modified, added and untracked files, sorted and de-duplicated.
export async function changedFiles(wt: { path: string; gitDir: string }): Promise<string[]> {
  const out = await worktreeGit(wt, ["status", "--porcelain", "-z", "--untracked-files=all", "--ignore-submodules=all"]);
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

/**
 * Tracked symlinks (git mode 120000) of a worktree that an agent could use to reach outside it, as sorted
 * repo-relative paths. Allowed only: a relative target with no `..` segment that exists and whose real path is
 * inside the worktree and not its `.git`. Everything else (absolute, any `..`, dangling, a loop, outside, into
 * `.git`) is listed: opencode's outside-directory check does not follow symlinks, and the kernel applies a
 * later `..` after following a link, so textual checks of dangling targets can't be trusted.
 */
export async function outwardSymlinks(wt: { path: string; gitDir: string }): Promise<string[]> {
  return linksLeaving(wt.path, await worktreeGit(wt, ["ls-files", "-s", "-z"]), true);
}

/**
 * The same check for a read-only task's project folder (any folder in a git work tree, not a worktree subharness
 * made): tracked symlinks under `dir` that lead outside it, as sorted paths relative to `dir`. Untracked symlinks
 * are not looked at. git runs with fsmonitor off and no system config.
 */
export async function projectOutwardSymlinks(dir: string): Promise<string[]> {
  const out = await git(dir, ["-c", "core.fsmonitor=false", "ls-files", "-s", "-z"], { GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" });
  return linksLeaving(dir, out, false);
}

/** The mode-120000 entries of `ls-files -s -z` output (paths relative to `dir`) that don't stay inside `dir`. */
function linksLeaving(dir: string, lsFiles: string, excludeDotGit: boolean): string[] {
  const root = realpathSync(dir);
  const dotGit = join(root, ".git");
  const bad: string[] = [];
  for (const entry of lsFiles.split("\0")) {
    const tab = entry.indexOf("\t");
    if (tab < 0 || !entry.startsWith("120000 ")) continue;
    const rel = entry.slice(tab + 1);
    const link = join(root, rel);
    try {
      const target = readlinkSync(link);
      if (isAbsolute(target) || target.split(/[\\/]+/).includes("..")) throw new Error("absolute or ..");
      const real = realpathSync(link); // throws when dangling or a loop
      const r = relative(root, real);
      const inside = r !== "" && r !== ".." && !r.startsWith(`..${sep}`) && !isAbsolute(r);
      if (!inside || (excludeDotGit && (real === dotGit || real.startsWith(dotGit + sep)))) throw new Error("outside");
    } catch {
      bad.push(rel);
    }
  }
  return bad.sort();
}
