import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { broadDirProblem, resolveProjectDir } from "../src/project.ts";

function tmp(t: { after: (f: () => void) => void }) {
  const d = mkdtempSync(join(tmpdir(), "subharness-proj-"));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

test("arg beats roots beats cwd", (t) => {
  const a = tmp(t), r = tmp(t), c = tmp(t);
  assert.equal(resolveProjectDir(a, [pathToFileURL(r).href], c), a);
  assert.equal(resolveProjectDir(undefined, [pathToFileURL(r).href], c), r);
  assert.equal(resolveProjectDir(undefined, [], c), c);
});

test("file URI root decodes to a path", (t) => {
  const r = tmp(t);
  assert.equal(resolveProjectDir(undefined, [pathToFileURL(r).href], "/nonexistent-zzz"), r);
});

test("skips unusable candidates and non-file roots", (t) => {
  const r = tmp(t), c = tmp(t);
  const file = join(c, "f.txt");
  writeFileSync(file, "x");
  assert.equal(resolveProjectDir("/nonexistent-zzz", ["http://example.com/x", pathToFileURL(r).href], c), r);
  assert.equal(resolveProjectDir(file, [], c), c);
});

test("nothing usable gives undefined", () => {
  assert.equal(resolveProjectDir(undefined, ["http://x/y", "file:///nonexistent-zzz"], "/nonexistent-yyy"), undefined);
});

test("broadDirProblem: `/`, a home directory and its ancestors are too broad; folders below home and elsewhere are not", (t) => {
  const base = realpathSync(tmp(t));
  const home = join(base, "a", "b", "home");
  const proj = join(home, "proj");
  const other = join(base, "x");
  mkdirSync(proj, { recursive: true });
  mkdirSync(other);
  symlinkSync(home, join(base, "home-link"));
  for (const d of ["/", home, join(base, "a"), join(base, "a", "b"), base, join(base, "home-link"), `${home}/`]) {
    assert.match(broadDirProblem(d, [home]) ?? "", /too broad.*SUBHARNESS_ALLOW_BROAD_DIR/, d);
  }
  assert.equal(broadDirProblem(proj, [home]), undefined);
  assert.equal(broadDirProblem(other, [home]), undefined);
  // every home given counts (os.homedir() and $HOME may differ); missing or empty ones are skipped
  assert.match(broadDirProblem(other, [home, other]) ?? "", /home/);
  assert.equal(broadDirProblem(proj, [undefined, "", join(base, "missing")]), undefined);
});
