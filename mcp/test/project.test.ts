import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveProjectDir } from "../src/project.ts";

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
