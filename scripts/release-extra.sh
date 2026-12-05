#!/usr/bin/env bash
# This plugin's release step, run by scripts/release.sh X.Y.Z after the version bump and the
# generator: sets the version of the npm package (mcp/package.json and its lockfile, no git tag)
# and rebuilds mcp/dist/server.js, which embeds the version from plugin.config.json.
# Usage: bash scripts/release-extra.sh X.Y.Z (the version is already in plugin.config.json)
set -euo pipefail
cd "$(dirname "$0")/../mcp"
npm version "$1" --no-git-tag-version --allow-same-version >/dev/null
npm ci --no-audit --no-fund --silent
node scripts/bundle.mjs
