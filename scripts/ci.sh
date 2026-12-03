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
# README badge: the number of skills (appended only in CI, where CI_BADGES names a file).
if [ -n "${CI_BADGES:-}" ]; then
  skills=$(find skills -mindepth 2 -maxdepth 2 -name SKILL.md | wc -l | tr -d ' ')
  echo "skills|skills|$skills|blue" >> "$CI_BADGES"
fi
