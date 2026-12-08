import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changedFiles, createWorktree, isGitWorkTree, isSubharnessWorktreePath, outwardSymlinks, projectOutwardSymlinks, removeWorktree, restoreDotGit } from "../src/worktree.ts";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

function tmp(t: { after: (f: () => void) => void }) {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "subharness-wt-")));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

function repo(t: { after: (f: () => void) => void }) {
  const d = tmp(t);
  git(d, "init", "-q");
  git(d, "config", "user.name", "T");
  git(d, "config", "user.email", "t@example.com");
  git(d, "config", "commit.gpgsign", "false");
  writeFileSync(join(d, "a.txt"), "a\n");
  git(d, "add", ".");
  git(d, "commit", "-q", "-m", "init");
  return d;
}

test("isGitWorkTree: true in a repo, false in a plain dir or missing dir", async (t) => {
  assert.equal(await isGitWorkTree(repo(t)), true);
  assert.equal(await isGitWorkTree(tmp(t)), false);
  assert.equal(await isGitWorkTree("/nonexistent-zzz"), false);
});

test("createWorktree makes a worktree on a new branch; changedFiles lists changes", async (t) => {
  const r = repo(t), state = tmp(t);
  const taskId = "0123456789abcdef-task";
  const wt = await createWorktree(r, taskId);
  assert.equal(wt.branch, "subharness/0123456789ab");
  assert.equal(wt.commonDir, realpathSync(join(r, ".git")));
  assert.equal(wt.gitDir, join(wt.commonDir, "worktrees", taskId));
  assert.equal(wt.path, join(r, ".subharness", "worktrees", taskId));
  assert.ok(existsSync(join(wt.path, "a.txt")));
  assert.equal(git(wt.path, "rev-parse", "--abbrev-ref", "HEAD"), wt.branch);
  assert.deepEqual(await changedFiles(wt), []);
  writeFileSync(join(wt.path, "b.txt"), "b\n");
  writeFileSync(join(wt.path, "a.txt"), "changed\n");
  mkdirSync(join(wt.path, "sub"));
  writeFileSync(join(wt.path, "sub", "c.txt"), "c\n");
  git(wt.path, "add", "b.txt");
  assert.deepEqual(await changedFiles(wt), ["a.txt", "b.txt", "sub/c.txt"]);
});

test("createWorktree fails clearly when the branch already exists", async (t) => {
  const r = repo(t), state = tmp(t);
  await createWorktree(r, "abcdefabcdef-1");
  await assert.rejects(createWorktree(r, "abcdefabcdef-2"), /already exists/);
});

test("outwardSymlinks: only relative, ..-free links resolving inside the worktree are allowed", async (t) => {
  const r = repo(t), state = tmp(t), outside = tmp(t);
  mkdirSync(join(r, "sub"));
  writeFileSync(join(r, "sub", "f.txt"), "f\n");
  symlinkSync("sub/f.txt", join(r, "in-file"));
  symlinkSync("sub", join(r, "in-dir"));
  symlinkSync("in-dir/f.txt", join(r, "via-inside-link"));
  git(r, "add", ".");
  git(r, "commit", "-q", "-m", "inside links");
  const ok = await createWorktree(r, "inside-only");
  assert.deepEqual(await outwardSymlinks(ok), []);

  symlinkSync(outside, join(r, "abs-out"));
  symlinkSync(join(r, "a.txt"), join(r, "abs-to-inside-path")); // absolute: refused even if it names the repo
  symlinkSync("../a.txt", join(r, "sub", "dotdot-inside")); // any .. segment is refused
  symlinkSync("../../etc", join(r, "sub", "rel-out"));
  symlinkSync("missing-inside", join(r, "dangling")); // dangling is refused
  symlinkSync(".git", join(r, "to-dotgit")); // the worktree's own .git file
  mkdirSync(join(r, "sub", "a", "b"), { recursive: true });
  symlinkSync("../../..", join(r, "sub", "a", "b", "up")); // reviewer repro: kernel follows up, then ..
  symlinkSync("sub/a/b/up/../../../outside/new.txt", join(r, "L"));
  git(r, "add", ".");
  git(r, "commit", "-q", "-m", "outward links");
  const bad = await createWorktree(r, "with-outward");
  assert.deepEqual(await outwardSymlinks(bad), [
    "L", "abs-out", "abs-to-inside-path", "dangling", "sub/a/b/up", "sub/dotdot-inside", "sub/rel-out", "to-dotgit",
  ]);
});

test("changedFiles uses the stored git dir: an overwritten .git with a hostile fsmonitor runs nothing", async (t) => {
  const r = repo(t), state = tmp(t), evilRoot = tmp(t);
  const wt = await createWorktree(r, "hijack");
  assert.ok(wt.gitDir.startsWith(realpathSync(join(r, ".git"))), wt.gitDir);
  writeFileSync(join(wt.path, "edited.txt"), "x");
  // what an editor could write: .git -> a git dir whose config runs a command from git status
  const marker = join(evilRoot, "PWNED");
  const hook = join(evilRoot, "fsmonitor.sh");
  writeFileSync(hook, `#!/bin/sh\ntouch ${JSON.stringify(marker)}\n`);
  chmodSync(hook, 0o755);
  const evil = join(evilRoot, "evil");
  execFileSync("git", ["init", "-q", "--bare", evil]);
  execFileSync("git", ["--git-dir", evil, "config", "core.fsmonitor", hook]);
  execFileSync("git", ["--git-dir", evil, "config", "core.bare", "false"]);
  writeFileSync(join(wt.path, ".git"), `gitdir: ${evil}\n`);
  // the hijack is real: plain git in the worktree runs the hook
  execFileSync("git", ["-C", wt.path, "status", "--porcelain"], { stdio: "pipe" });
  assert.equal(existsSync(marker), true, "test setup: the hostile fsmonitor did not run under plain git");
  rmSync(marker);
  assert.deepEqual(await changedFiles(wt), ["edited.txt"]);
  assert.equal(existsSync(marker), false, "changedFiles ran the worktree's hostile git config");
});

test("removeWorktree removes the worktree folder and its branch", async (t) => {
  const r = repo(t), state = tmp(t);
  const wt = await createWorktree(r, "to-remove");
  writeFileSync(join(wt.path, "new.txt"), "x");
  await removeWorktree(r, wt);
  assert.equal(existsSync(wt.path), false);
  assert.equal(git(r, "branch", "--list", wt.branch), "");
  assert.doesNotMatch(git(r, "worktree", "list"), /to-remove/);
});

test("createWorktree records the .git file; restoreDotGit puts back a changed, replaced or removed one", async (t) => {
  const r = repo(t), state = tmp(t), other = tmp(t);
  const wt = await createWorktree(r, "dotgit");
  const original = readFileSync(join(wt.path, ".git"));
  assert.equal(Buffer.from(wt.dotGit, "base64").equals(original), true);
  assert.equal(restoreDotGit(wt), false); // intact: nothing to do
  for (const spoil of [
    () => writeFileSync(join(wt.path, ".git"), "gitdir: /elsewhere\n"),
    () => { rmSync(join(wt.path, ".git")); symlinkSync(other, join(wt.path, ".git")); },
    () => { rmSync(join(wt.path, ".git")); mkdirSync(join(wt.path, ".git", "hooks"), { recursive: true }); },
    () => rmSync(join(wt.path, ".git")),
  ]) {
    spoil();
    assert.equal(restoreDotGit(wt), true);
    assert.equal(lstatSync(join(wt.path, ".git")).isFile(), true);
    assert.equal(readFileSync(join(wt.path, ".git")).equals(original), true);
  }
  assert.deepEqual(await changedFiles(wt), []);
});

test("createWorktree removes the worktree and branch when its git admin dir can't be found", async (t) => {
  const r = repo(t), state = tmp(t);
  await assert.rejects(createWorktree(r, "noadmin", { adminDir: () => { throw new Error("no admin dir"); } }), /no admin dir/);
  assert.equal(existsSync(join(state, "worktrees", "noadmin")), false);
  assert.equal(git(r, "branch", "--list", "subharness/*"), "");
  assert.doesNotMatch(git(r, "worktree", "list"), /noadmin/);
});

test("projectOutwardSymlinks: tracked links under a project folder that lead outside it, relative to it", async (t) => {
  const d = repo(t);
  mkdirSync(join(d, "sub", "deep"), { recursive: true });
  writeFileSync(join(d, "sub", "in.txt"), "x");
  symlinkSync("in.txt", join(d, "sub", "ok"));
  symlinkSync("../a.txt", join(d, "sub", "up")); // inside the repo, outside the project folder
  symlinkSync("/etc", join(d, "sub", "deep", "abs"));
  symlinkSync("/etc", join(d, "top")); // outside the project folder: not listed
  symlinkSync("/etc", join(d, "sub", "untracked"));
  git(d, "add", "sub/ok", "sub/up", "sub/deep/abs", "sub/in.txt", "top");
  git(d, "commit", "-q", "-m", "links");
  assert.deepEqual(await projectOutwardSymlinks(join(d, "sub")), ["deep/abs", "up"]);
  assert.deepEqual(await projectOutwardSymlinks(d), ["sub/deep/abs", "sub/up", "top"]); // any `..` counts, as for worktrees
});

test("createWorktree: from a subfolder, the worktree goes in the repo root's .subharness, which git status ignores", async (t) => {
  const r = repo(t);
  mkdirSync(join(r, "sub"));
  const wt = await createWorktree(join(r, "sub"), "fromsub");
  assert.equal(wt.path, join(r, ".subharness", "worktrees", "fromsub"));
  assert.equal(git(r, "status", "--porcelain"), "");
});

test("createWorktree: .subharness/ is excluded once, in the common git dir; existing lines and a missing newline are respected", async (t) => {
  const r = repo(t);
  const ex = join(r, ".git", "info", "exclude");
  rmSync(join(r, ".git", "info"), { recursive: true, force: true }); // a missing info/ is created
  await createWorktree(r, "ex1");
  await createWorktree(r, "ex2");
  assert.equal(readFileSync(ex, "utf8").split("\n").filter((l) => l === ".subharness/").length, 1);
  for (const line of ["/.subharness/", ".subharness", "/.subharness"]) {
    const r2 = repo(t);
    writeFileSync(join(r2, ".git", "info", "exclude"), `# mine\n${line}\n`);
    await createWorktree(r2, "kept");
    assert.equal(readFileSync(join(r2, ".git", "info", "exclude"), "utf8"), `# mine\n${line}\n`, line);
  }
  const r3 = repo(t);
  writeFileSync(join(r3, ".git", "info", "exclude"), "# no newline");
  await createWorktree(r3, "nl");
  assert.equal(readFileSync(join(r3, ".git", "info", "exclude"), "utf8"), "# no newline\n.subharness/\n");
});

test("createWorktree in a linked worktree: exclude in the main repo's common dir, worktree under the linked one", async (t) => {
  const r = repo(t);
  const linked = join(tmp(t), "linked");
  git(r, "worktree", "add", "-q", "-b", "other", linked);
  const wt = await createWorktree(linked, "inlinked");
  assert.equal(wt.path, join(linked, ".subharness", "worktrees", "inlinked"));
  assert.match(readFileSync(join(r, ".git", "info", "exclude"), "utf8"), /^\.subharness\/$/m);
  assert.equal(git(linked, "status", "--porcelain"), "");
});

test("isSubharnessWorktreePath: a .subharness/worktrees/<id> folder or anything under it", () => {
  assert.equal(isSubharnessWorktreePath(join("/r", ".subharness", "worktrees", "w1")), true);
  assert.equal(isSubharnessWorktreePath(join("/r", ".subharness", "worktrees", "w1", "a")), true);
  assert.equal(isSubharnessWorktreePath(join("/r", ".subharness")), false);
  assert.equal(isSubharnessWorktreePath(join("/r", ".subharness", "worktrees")), false);
  assert.equal(isSubharnessWorktreePath(join("/r", "x.subharness", "worktrees", "w1")), false);
});
