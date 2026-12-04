// Bundles src/server.ts into dist/server.js. With --check, bundles to a temp file and
// exits 1 if the committed dist/server.js differs.
import { build } from "esbuild";
import { readFileSync, mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { version } = JSON.parse(readFileSync(join(root, "..", "plugin.config.json"), "utf8"));
const check = process.argv.includes("--check");
const dist = join(root, "dist", "server.js");
const tmp = check ? mkdtempSync(join(tmpdir(), "subharness-bundle-")) : null;
const outfile = check ? join(tmp, "server.js") : dist;

try {
  await build({
    // Paths in the output's comments are relative to absWorkingDir: pin it, so the bundle is the same from any cwd.
    absWorkingDir: root,
    entryPoints: [join(root, "src", "server.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    banner: { js: "#!/usr/bin/env node" },
    define: { __SUBHARNESS_VERSION__: JSON.stringify(version) },
    logLevel: "warning",
  });
  if (check) {
    if (!existsSync(dist) || readFileSync(dist, "utf8") !== readFileSync(outfile, "utf8")) {
      console.error("mcp/dist/server.js is stale: run `npm --prefix mcp run bundle` and commit it");
      process.exitCode = 1;
    }
  }
} finally {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
}
