// Writes mcp/README.md (the npm package's README) from the repo's root README.md, with relative
// links and images rewritten to absolute GitHub URLs pinned to a release tag.
// Usage: node scripts/npm-readme.mjs <tag>   (run from mcp/; the workflow does this before publishing)
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = "https://github.com/rjstone/subharness-plugin";

function absolute(target, tag, image) {
  if (/^(https?:\/\/|mailto:|#)/i.test(target) || target === "") return target;
  const path = target.replace(/^(\.\/)+/, "").replace(/^\/+/, "");
  return `${REPO}/${image ? "raw" : "blob"}/${tag}/${path}`;
}

// Rewrites inline links and images `[text](target "title")` outside fenced code blocks.
export function rewriteLinks(markdown, tag) {
  let fenced = false;
  return markdown
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; return line; }
      if (fenced) return line;
      return line.replace(/(!?)\[([^\]]*)\]\(\s*([^)\s]+)((?:\s+"[^"]*")?)\s*\)/g,
        (_m, bang, text, target, title) => `${bang}[${text}](${absolute(target, tag, bang === "!")}${title})`);
    })
    .join("\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const tag = process.argv[2];
  if (!/^v\d+\.\d+\.\d+$/.test(tag ?? "")) {
    console.error("usage: node scripts/npm-readme.mjs vX.Y.Z");
    process.exit(2);
  }
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const out = join(root, "mcp", "README.md");
  writeFileSync(out, rewriteLinks(readFileSync(join(root, "README.md"), "utf8"), tag));
  console.log(`wrote ${out} for ${tag}`);
}
