import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changedFiles, createWorktree, isGitWorkTree, outwardSymlinks, removeWorktree } from "../src/worktree.ts";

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
  const wt = await createWorktree(r, state, taskId);
  assert.equal(wt.branch, "subharness/0123456789ab");
  assert.equal(wt.path, join(state, "worktrees", taskId));
  assert.ok(existsSync(join(wt.path, "a.txt")));
  assert.equal(git(wt.path, "rev-parse", "--abbrev-ref", "HEAD"), wt.branch);
  assert.deepEqual(await changedFiles(wt.path), []);
  writeFileSync(join(wt.path, "b.txt"), "b\n");
  writeFileSync(join(wt.path, "a.txt"), "changed\n");
  mkdirSync(join(wt.path, "sub"));
  writeFileSync(join(wt.path, "sub", "c.txt"), "c\n");
  git(wt.path, "add", "b.txt");
  assert.deepEqual(await changedFiles(wt.path), ["a.txt", "b.txt", "sub/c.txt"]);
});

test("createWorktree fails clearly when the branch already exists", async (t) => {
  const r = repo(t), state = tmp(t);
  await createWorktree(r, state, "abcdefabcdef-1");
  await assert.rejects(createWorktree(r, state, "abcdefabcdef-2"), /already exists/);
});

test("outwardSymlinks: links inside the worktree are fine, links leaving it are listed", async (t) => {
  const r = repo(t), state = tmp(t), outside = tmp(t);
  mkdirSync(join(r, "sub"));
  writeFileSync(join(r, "sub", "f.txt"), "f\n");
  symlinkSync("sub/f.txt", join(r, "in-file"));
  symlinkSync("sub", join(r, "in-dir"));
  symlinkSync("../a.txt", join(r, "sub", "up-inside"));
  symlinkSync("missing-inside", join(r, "dangling-inside"));
  git(r, "add", ".");
  git(r, "commit", "-q", "-m", "inside links");
  const ok = await createWorktree(r, state, "inside-only");
  assert.deepEqual(await outwardSymlinks(ok.path), []);

  symlinkSync(outside, join(r, "abs-out"));
  symlinkSync("../../etc", join(r, "sub", "rel-out"));
  symlinkSync(join(outside, "missing", "f"), join(r, "dangling-out"));
  symlinkSync("in-dir/../../x", join(r, "via-link-out"));
  git(r, "add", ".");
  git(r, "commit", "-q", "-m", "outward links");
  const bad = await createWorktree(r, state, "with-outward");
  assert.deepEqual(await outwardSymlinks(bad.path), ["abs-out", "dangling-out", "sub/rel-out", "via-link-out"]);
});

test("removeWorktree removes the worktree folder and its branch", async (t) => {
  const r = repo(t), state = tmp(t);
  const wt = await createWorktree(r, state, "to-remove");
  writeFileSync(join(wt.path, "new.txt"), "x");
  await removeWorktree(r, wt);
  assert.equal(existsSync(wt.path), false);
  assert.equal(git(r, "branch", "--list", wt.branch), "");
  assert.doesNotMatch(git(r, "worktree", "list"), /to-remove/);
});
