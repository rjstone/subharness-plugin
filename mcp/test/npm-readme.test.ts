import { test } from "node:test";
import assert from "node:assert/strict";
import { rewriteLinks } from "../scripts/npm-readme.mjs";

const base = "https://github.com/rjstone/subharness-plugin";

test("relative file link becomes a blob URL pinned to the tag", () => {
  assert.equal(rewriteLinks("See [LICENSE](LICENSE).", "v1.2.3"), `See [LICENSE](${base}/blob/v1.2.3/LICENSE).`);
});

test("relative image becomes a raw URL", () => {
  assert.equal(rewriteLinks("![logo](assets/icon.png)", "v1.2.3"), `![logo](${base}/raw/v1.2.3/assets/icon.png)`);
});

test("absolute http(s) and mailto targets stay", () => {
  const s = "[a](https://example.com/x) [b](http://example.com) [c](mailto:a@example.com)";
  assert.equal(rewriteLinks(s, "v1.2.3"), s);
});

test("pure anchors stay", () => {
  assert.equal(rewriteLinks("[keys](#keys)", "v1.2.3"), "[keys](#keys)");
});

test("./x paths lose the ./ prefix; titles and fenced code are kept", () => {
  assert.equal(rewriteLinks('[d](./docs/x.md "T")', "v1.2.3"), `[d](${base}/blob/v1.2.3/docs/x.md "T")`);
  const fenced = "```\n[x](y)\n```";
  assert.equal(rewriteLinks(fenced, "v1.2.3"), fenced);
});
