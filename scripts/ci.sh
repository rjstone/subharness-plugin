#!/usr/bin/env bash
# This repo's own checks. The shared check workflow (rjstone/plugin-marketplace) runs it in CI; run it
# by hand before committing. Claude Code validation is separate (see CLAUDE.md).
set -euo pipefail
cd "$(dirname "$0")/.."
npm test
node scripts/build.ts --check
npm run typecheck
npm --prefix mcp ci --silent
npm --prefix mcp test
npm --prefix mcp run typecheck
npm --prefix mcp run bundle:check
# The npm package's version must match the plugin's (scripts/release-extra.sh sets it at release).
plugin_version=$(node -p 'require("./plugin.config.json").version')
npm_version=$(node -p 'require("./mcp/package.json").version')
if [ "$plugin_version" != "$npm_version" ]; then
  echo "mcp/package.json version $npm_version != plugin.config.json version $plugin_version: run scripts/release-extra.sh $plugin_version" >&2
  exit 1
fi
# server.json (the MCP Registry entry) must carry the plugin's version too.
for v in $(node -p 'const s=require("./server.json"); [s.version,...s.packages.map(p=>p.version)].join(" ")'); do
  if [ "$v" != "$plugin_version" ]; then
    echo "server.json version $v != plugin.config.json version $plugin_version: run scripts/release-extra.sh $plugin_version" >&2
    exit 1
  fi
done
# README badge: the number of skills (appended only in CI, where CI_BADGES names a file).
if [ -n "${CI_BADGES:-}" ]; then
  skills=$(find skills -mindepth 2 -maxdepth 2 -name SKILL.md | wc -l | tr -d ' ')
  echo "skills|skills|$skills|blue" >> "$CI_BADGES"
fi
