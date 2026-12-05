#!/usr/bin/env bash
# Runs every spike and stores its output in output/. Needs: opencode 2.4.x on PATH, Node >= 22.
cd "$(dirname "$0")" && mkdir -p output
for f in q0-real-free-model q1-prompt q2-isolation q3-agents q4-concurrency q5-events q6-permissions q7-list; do
  echo "== $f"; timeout 300 node "$f.mjs" > "output/$f.txt" 2>&1; echo "exit $?"
done
