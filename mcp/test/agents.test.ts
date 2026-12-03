import { test } from "node:test";
import assert from "node:assert/strict";
import { READ_ONLY_COMMANDS, pluginAgents } from "../src/agents.ts";

interface Rule { action: string; resource: string; effect: string }
interface AgentCfg { description: string; mode: string; system: string; permissions: Rule[] }

/**
 * opencode 2.4.4's rule matching, as the spike note (Q6) and a live probe recorded it: a glob over the
 * literal text, `*` = any run of characters (newlines too), `?` = one character, a trailing " *" also
 * matches nothing ("ls *" matches "ls"), and the last matching rule wins. opencode also splits compound
 * commands and checks each part; this evaluator checks the whole text only, which is stricter: a
 * command it denies is denied by our rules alone.
 */
function globToRegExp(glob: string): RegExp {
  let src = "";
  for (const ch of glob) src += ch === "*" ? ".*" : ch === "?" ? "." : ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  if (src.endsWith(" .*")) src = src.slice(0, -3) + "( .*)?";
  return new RegExp("^" + src + "$", "s");
}

function evaluate(rules: Rule[], action: string, resource: string): string | undefined {
  let effect: string | undefined;
  for (const r of rules) if ((r.action === "*" || r.action === action) && globToRegExp(r.resource).test(resource)) effect = r.effect;
  return effect;
}

const agents = pluginAgents() as Record<string, AgentCfg>;
const reader = agents["subharness-reader"];
const editor = agents["subharness-editor"];

test("both agents exist as opencode v2 subagents with a system prompt", () => {
  assert.deepEqual(Object.keys(agents).sort(), ["subharness-editor", "subharness-reader"]);
  for (const a of [reader, editor]) {
    assert.equal(a.mode, "subagent");
    assert.ok(a.description.length > 0);
    assert.ok(a.system.length > 0);
    assert.ok(Array.isArray(a.permissions));
  }
});

test("effects are only allow or deny, never ask", () => {
  for (const a of [reader, editor]) for (const r of a.permissions) assert.ok(r.effect === "allow" || r.effect === "deny", JSON.stringify(r));
});

test("reader: edit and write denied, and so are execute and subagent", () => {
  for (const tool of ["edit", "write", "execute", "subagent"]) assert.equal(evaluate(reader.permissions, tool, "any/file.txt"), "deny", tool);
});

test("reader: the shell default is deny and comes first", () => {
  const first = reader.permissions.find((r) => r.action === "shell");
  assert.deepEqual(first, { action: "shell", resource: "*", effect: "deny" });
  assert.equal(evaluate(reader.permissions, "shell", "some-unknown-command --flag"), "deny");
});

test("reader: every READ_ONLY_COMMANDS entry is an allow rule", () => {
  for (const p of READ_ONLY_COMMANDS) assert.ok(reader.permissions.some((r) => r.action === "shell" && r.resource === p && r.effect === "allow"), p);
});

test("reader: read-only commands pass", () => {
  for (const cmd of ["ls", "ls -la src", "cat README.md", "grep -rn foo src", "rg -n foo", "head -n 20 a.ts", "tail -n 5 a.ts",
    "wc -l a.ts", "find . -name '*.ts'", "git log --oneline -5", "git diff --cached", "git diff HEAD~1 -- src", "git show HEAD",
    "git status", "git status --short"]) assert.equal(evaluate(reader.permissions, "shell", cmd), "allow", cmd);
});

test("reader: writing, chaining and non-listed commands are denied", () => {
  for (const cmd of ["ls > f", "cat a >> b", "cat < a", "cat a; rm b", "ls && rm b", "ls & rm b", "git log | sh", "cat $(rm x)",
    "cat `rm x`", "ls\nrm x", "echo x", "rm -rf /", "touch x", "find . -delete", "find . -exec rm {} ;", "find . -execdir rm {} +",
    "find . -fprint out", "find . -fprintf out %p", "find . -fls out", "find . -ok rm {} ;", "git commit -m x", "git push",
    "git -c core.pager=sh log", "git log -c core.pager=sh", "git log --output=f", "git diff -o f", "git diff --ext-diff",
    "rg --pre sh foo", "sh -c ls", "git checkout .", "git reset --hard"]) assert.equal(evaluate(reader.permissions, "shell", cmd), "deny", cmd);
});

test("no READ_ONLY_COMMANDS pattern by itself matches a writing command", () => {
  const only = (p: string): Rule[] => [{ action: "shell", resource: "*", effect: "deny" }, { action: "shell", resource: p, effect: "allow" }];
  for (const p of READ_ONLY_COMMANDS) for (const cmd of ["rm -rf x", "git commit -m x", "git push", "touch x", "echo x"])
    assert.equal(evaluate(only(p), "shell", cmd), "deny", `${p} vs ${cmd}`);
});

test("reader prompt: read-only, whole files once, answer when it can", () => {
  assert.match(reader.system, /read-only/i);
  assert.match(reader.system, /whole file/i);
  assert.match(reader.system, /once/i);
  assert.match(reader.system, /answer/i);
});

test("editor: edit, write and shell allowed", () => {
  for (const tool of ["edit", "write"]) assert.equal(evaluate(editor.permissions, tool, "src/a.ts"), "allow", tool);
  for (const cmd of ["npm test", "ls > f", "touch x"]) assert.equal(evaluate(editor.permissions, "shell", cmd), "allow", cmd);
});

test("editor prompt: isolated worktree, only the brief, never commits, stays in its directory", () => {
  assert.match(editor.system, /isolated worktree/i);
  assert.match(editor.system, /only what the brief asks/i);
  assert.match(editor.system, /never commit/i);
  assert.match(editor.system, /outside (your|its) working directory/i);
});

test("neither agent's env files need an ask: .env reads are denied, .env.example allowed", () => {
  for (const a of [reader, editor]) {
    assert.equal(evaluate(a.permissions, "read", "/w/.env"), "deny");
    assert.equal(evaluate(a.permissions, "read", "/w/.env.local"), "deny");
    assert.equal(evaluate(a.permissions, "read", "/w/.env.example"), "allow");
  }
});

test("pluginAgents returns a fresh object each call", () => {
  const a = pluginAgents() as Record<string, AgentCfg>;
  a["subharness-reader"].permissions.push({ action: "shell", resource: "*", effect: "allow" });
  assert.equal(evaluate((pluginAgents() as Record<string, AgentCfg>)["subharness-reader"].permissions, "shell", "rm x"), "deny");
});
