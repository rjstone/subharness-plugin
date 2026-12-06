#!/usr/bin/env bash
# This plugin's release step, run by scripts/release.sh X.Y.Z after the version bump, the generator
# and the npm version sync: reinstalls the MCP server's dependencies and rebuilds mcp/dist/server.js,
# which embeds the version from plugin.config.json.
# Usage: bash scripts/release-extra.sh X.Y.Z (the version is already in plugin.config.json)
set -euo pipefail
cd "$(dirname "$0")/../mcp"
npm ci --no-audit --no-fund --silent
node scripts/bundle.mjs
