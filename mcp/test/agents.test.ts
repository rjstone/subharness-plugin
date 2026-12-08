import { test } from "node:test";
import assert from "node:assert/strict";
import { READ_ONLY_COMMANDS, editorRules, pluginAgents, sessionRules } from "../src/agents.ts";

interface Rule { action: string; resource: string; effect: string }
interface AgentCfg { description: string; mode: string; system: string; permissions: Rule[] }

/**
 * opencode 2.4.4's rule matching, copied from its bundled matcher (the review of task 6 and a live probe
 * confirmed it): both the text and the glob get every `\` replaced by `/`; regex specials in the glob are
 * escaped, `*` = any characters (newlines too), `?` = one character; a trailing " *" is optional; anchored.
 * The last matching rule wins. opencode also splits compound commands and checks each part; this evaluator
 * checks the whole text, which is stricter: a command it denies is denied by our rules alone.
 */
function globToRegExp(glob: string): RegExp {
  let src = glob.replaceAll("\\", "/").replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  if (src.endsWith(" .*")) src = src.slice(0, -3) + "( .*)?";
  return new RegExp("^" + src + "$", "s");
}

const matches = (glob: string, text: string) => globToRegExp(glob).test(text.replaceAll("\\", "/"));

function evaluate(rules: Rule[], action: string, resource: string): string | undefined {
  let effect: string | undefined;
  for (const r of rules) if ((r.action === "*" || r.action === action) && matches(r.resource, resource)) effect = r.effect;
  return effect;
}

/**
 * An agent's effective rules in opencode 2.4.4: built-in defaults (spike output q3-agents.txt: `* * allow`, then an
 * `ask` before the read tool opens a .env file), then the agent's own rules.
 */
const DEFAULTS: Rule[] = [
  { action: "*", resource: "*", effect: "allow" },
  { action: "read", resource: "*.env", effect: "ask" }, { action: "read", resource: "*.env.*", effect: "ask" },
  { action: "read", resource: "*.env.example", effect: "allow" },
];
const effective = (rules: Rule[]): Rule[] => [...DEFAULTS, ...rules];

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

test("reader: edit and write denied, and so are execute, subagent, webfetch and websearch", () => {
  for (const tool of ["edit", "write", "execute", "subagent", "webfetch", "websearch"]) assert.equal(evaluate(reader.permissions, tool, "any/file.txt"), "deny", tool);
});

const withShell = ({ ...editor, permissions: sessionRules({ shell: "sandbox", allow: [] }) });
const ALL_RULE_SETS: [string, Rule[]][] = [
  ["reader", reader.permissions], ["editor", editor.permissions], ["editor+shell", withShell.permissions],
  ["isolation", sessionRules({ shell: "none", allow: [] })], ["isolation+shell", sessionRules({ shell: "sandbox", allow: [] })],
];

test("allowlist first: every rule set starts by denying every tool", () => {
  for (const [name, rules] of ALL_RULE_SETS) assert.deepEqual(rules[0], { action: "*", resource: "*", effect: "deny" }, name);
  assert.equal(evaluate(effective(reader.permissions), "shell", "some-unknown-command --flag"), "deny");
});

test("allowlist: tools not on the list are denied for every agent (question, MCP, custom and plugin tools, Code Mode)", () => {
  const others = ["question", "execute", "subagent", "webfetch", "websearch", "marker_write_marker", "marker.write_marker",
    "github_create_pull_request", "filesystem_write_file", "mytool", "browser", "todowrite", "patch", "external_directory"];
  for (const [name, rules] of ALL_RULE_SETS) for (const tool of others) {
    for (const res of ["*", "x", "/etc/passwd", "src/a.ts"]) assert.equal(evaluate(effective(rules), tool, res), "deny", `${name} ${tool} ${res}`);
  }
});

test("allowlist: read, glob, grep and skill work for both agents; edit and write only for the editor", () => {
  for (const [name, rules] of ALL_RULE_SETS) for (const tool of ["read", "glob", "grep", "skill"]) {
    assert.equal(evaluate(effective(rules), tool, "src/a.ts"), "allow", `${name} ${tool}`);
  }
  for (const tool of ["edit", "write"]) {
    assert.equal(evaluate(effective(reader.permissions), tool, "src/a.ts"), "deny", tool);
    for (const [name, rules] of ALL_RULE_SETS.slice(1)) assert.equal(evaluate(effective(rules), tool, "src/a.ts"), "allow", `${name} ${tool}`);
  }
});

test("no `ask` survives in any agent's effective rules (nobody answers a subagent)", () => {
  const actions = ["read", "edit", "write", "glob", "grep", "skill", "shell", "question", "external_directory", "doom_loop", "x_mcp_tool"];
  const resources = ["*", "a.txt", ".env", "/w/.env", "/w/.env.local", "/w/.env.example", "/etc/passwd", "ls", "rm -rf x"];
  for (const [name, rules] of ALL_RULE_SETS) for (const a of actions) for (const r of resources) {
    assert.notEqual(evaluate(effective(rules), a, r), "ask", `${name} ${a} ${r}`);
  }
});

test("reader: confined to the project (external_directory denied, also over a user rule that allows it)", () => {
  assert.equal(evaluate(effective(reader.permissions), "external_directory", "/home/u/*"), "deny");
  assert.equal(evaluate([{ action: "external_directory", resource: "*", effect: "allow" }, ...reader.permissions], "external_directory", "/x/*"), "deny");
});

test("reader: shell arguments that leave the project or name a dotfile are denied", () => {
  for (const cmd of ["cat /etc/passwd", "cat /proc/self/environ", "head -n 5 /etc/hosts", "ls /", "ls -la /home", "wc -l /etc/passwd",
    "ls ..", "ls -la ..", "cat ../x", "cat src/../../x", "cat src/../../../etc/passwd", "ls ../..",
    "cat .env", "cat .ENV", "cat .Env.local", "cat sub/.env", "head -n 3 .env.production", "cat a.txt .env",
    "cat .e*", "cat .??v", "cat sub/.e*", "cat .*", "git show HEAD:.env", "git show HEAD:sub/.env", "git diff HEAD -- .env",
    "git log -p -- sub/.env", "cat \\etc\\passwd", "cat ./a.txt"]) {
    assert.equal(evaluate(effective(reader.permissions), "shell", cmd), "deny", cmd);
  }
});

test("reader and editor: .env files are denied to the read tool, and grep patterns naming them, in every case spelling", () => {
  for (const [name, rules] of ALL_RULE_SETS) {
    for (const p of [".env", "/w/.env", "/w/.ENV", "/w/.Env", "sub/.eNv", "/w/.env.local", "/w/.ENV.LOCAL", "/w/.env.", "/w/prod.env"]) {
      for (const tool of ["read", "grep"]) assert.equal(evaluate(effective(rules), tool, p), "deny", `${name} ${tool} ${p}`);
    }
    assert.equal(evaluate(effective(rules), "read", "/w/.env.example"), "allow", name);
    assert.equal(evaluate(effective(rules), "read", "/w/src/environment.ts"), "allow", name);
  }
});

test("reader: well-known secret locations are denied to the read tool, and glob patterns naming them, in any case spelling", () => {
  const rules = effective(reader.permissions);
  for (const p of ["/home/u/.ssh/id_ed25519", ".ssh/id_rsa", ".ssh", "/home/u/.ssh", "/home/u/.SSH/config", "/h/.Ssh/known_hosts",
    "/h/.aws/credentials", ".AWS/config", ".gnupg/private-keys-v1.d/x.key", "/h/.GnuPG/pubring.kbx", "/h/.netrc", ".NETRC",
    "/h/.config/gh/hosts.yml", ".config/gh", "/h/.Config/GH/hosts.yml", "/h/.claude/.credentials.json", ".claude/.credentials",
    "/h/.docker/config.json", ".Docker/Config.json", "/h/.kube/config", ".kube", "/h/.KUBE/cache/x",
    "/proc/1234/environ", "/proc/self/environ", "/proc/self/cmdline", "/proc/1/task/2/environ"]) {
    assert.equal(evaluate(rules, "read", p), "deny", `read ${p}`);
  }
  for (const pattern of [".ssh/*", "**/.ssh/**", "/h/.aws/*", "**/.kube/config", ".netrc", "**/.config/gh/*"]) {
    assert.equal(evaluate(rules, "glob", pattern), "deny", `glob ${pattern}`);
  }
  for (const p of ["src/ssh.ts", "docs/aws.md", "/w/.sshrc", "/w/.config/other/x.json", "/w/.dockerignore", "/w/.docker/notes.md",
    "/w/kube.yaml", "/w/src/netrc.ts", "/w/.claude/settings.json", "/w/proc/1/environ.ts"]) {
    assert.equal(evaluate(rules, "read", p), "allow", `read ${p}`);
  }
  for (const pattern of ["**/*.ts", "src/**", "docs/*.md"]) assert.equal(evaluate(rules, "glob", pattern), "allow", `glob ${pattern}`);
  // the shell already refuses every dot-word and absolute path
  for (const cmd of ["cat .ssh/id_rsa", "ls .aws", "cat sub/.netrc", "cat /proc/self/environ", "head .kube/config"]) {
    assert.equal(evaluate(rules, "shell", cmd), "deny", cmd);
  }
});

test("reader: the whole .git folder is denied (a remote URL in its config can hold a token); .gitignore stays readable", () => {
  const rules = effective(reader.permissions);
  for (const p of ["/w/.git/config", ".git/config", "/w/.GIT/CONFIG", "/w/.Git/Config", "/w/sub/.git/config", "/w/.git/config.worktree"]) {
    assert.equal(evaluate(rules, "read", p), "deny", `read ${p}`);
  }
  for (const pattern of [".git/config", "**/.git/config"]) assert.equal(evaluate(rules, "glob", pattern), "deny", `glob ${pattern}`);
  for (const p of ["/w/.git/HEAD", "/w/.git/refs/heads/main"]) assert.equal(evaluate(rules, "read", p), "deny", `read ${p}`);
  for (const p of ["/w/.gitignore", "/w/src/config.ts", "/w/config/app.json", "/w/.gitconfig.md"]) {
    assert.equal(evaluate(rules, "read", p), "allow", `read ${p}`);
  }
});

test("the injected agent config stays well below the 128 KiB limit of one environment variable", () => {
  assert.ok(JSON.stringify(pluginAgents()).length < 100_000);
});

test("reader: every READ_ONLY_COMMANDS entry is an allow rule", () => {
  for (const p of READ_ONLY_COMMANDS) assert.ok(reader.permissions.some((r) => r.action === "shell" && r.resource === p && r.effect === "allow"), p);
});

test("READ_ONLY_COMMANDS is the ruled list: no find, grep or rg", () => {
  assert.deepEqual([...READ_ONLY_COMMANDS], ["ls *", "cat *", "head *", "wc *", "pwd *", "git status *", "git log *", "git diff *", "git show *"]);
});

test("reader: read-only commands pass", () => {
  for (const cmd of ["ls", "ls -la src", "cat README.md", "cat src/a.ts", "head -n 20 a.ts", "wc -l a.ts", "pwd",
    "git status", "git status -s", "git log", "git log -1", "git log -5 -- src/a.ts", "git diff", "git diff --cached",
    "git diff --stat HEAD -- src", "git show HEAD", "git show -s HEAD"]) assert.equal(evaluate(reader.permissions, "shell", cmd), "allow", cmd);
});

/** Every bypass the task-6 review ran live, plus the classes the fix closes. */
const DENIED = [
  // writing and chaining
  "ls > f", "cat a >> b", "cat < a", "cat a; rm b", "ls && rm b", "ls & rm b", "git log | sh", "cat $(rm x)", "cat `rm x`", "ls\nrm x",
  "echo x", "rm -rf /", "touch x", "git commit -m x", "git push", "git checkout .", "git reset --hard", "sh -c ls",
  // the review's bypasses (find and rg are no longer allowed at all)
  "find . -name a.txt -e'xec' touch P {} +", "find . -name d.txt -de'lete'", "find . -name a.txt -fprin\\t P", "find . -e${u}xec touch P {} +",
  "find . -delete", "find . -exec rm {} ;", "grep -r x .", "rg x",
  "rg --hostname-bin=./mk.sh --hyperlink-format=default hello a.txt", "rg --hostname-bin ./mk.sh --hyperlink-format default hello a.txt",
  "git diff --no-index --out'put'=f a b", "git diff --no-index --outp=f a b", "git diff --outp f", "git diff --output f",
  "git diff --no-index a b", "git diff --no-i a b", "git diff --ext-diff", "git diff --textconv", "git log --paginate",
  "git -c core.pager=sh log", "git -c x log", "git log -c x", "git -C /tmp log", "git -Cx log", "git diff -O order", "git diff -Oorder",
  "git --exec-path", "git --e log",
  // the new character classes
  "cat 'a.txt'", "cat \"a.txt\"", "cat $HOME", "cat ${x}", "cat {a,b}", "cat [a].txt", "cat ~/.ssh/id_rsa", "head --lines=5 a",
  // backslash escapes inside git options (opencode sees `\` as `/`)
  "git diff -\\-output f", "git diff \\--output f", "git diff --\\output f", "git diff --o\\utput f", "git diff --n\\o-index a b",
  "git diff --no\\-index a b", "git diff --no-\\index a b", "git -\\c x log", "git \\-c x log",
  // never-ending
  // tail is not allowed at all: grouped short options (-qf, -1f) follow forever (re-review 2)
  "tail a", "tail -n 5 a.ts", "tail -f a", "tail -n 5 -F a", "tail --follow a", "tail -qf a.txt", "tail -1f a.txt",
  "tail -vf a.txt", "tail -zf a.txt", "tail -n1 -qf a.txt",
  // tab and carriage return separate words for bash, hiding options from rules that expect a space (re-review 1)
  "git diff HEAD\t--output\tP", "git log -1\t--output\tP", "git diff HEAD \t--output P",
  "git diff --stat\t--no-index\t--output\tP\ta.txt\tb.txt", "git diff\t--ext-diff", "git diff\t--textconv", "git diff\t-Oorder",
  "tail -n 1\t-f a.txt", "cat a.txt\r", "git log\r--output P",
  // gpg
  "git log --show-signature", "git log -1 --sh", "git show --show-signature HEAD",
];

test("reader: writing, chaining, escaping and non-listed commands are denied", () => {
  for (const cmd of DENIED) assert.equal(evaluate(reader.permissions, "shell", cmd), "deny", cmd);
});

test("known limit: `*`, `?` and `\\` cannot be named in an opencode rule; they reach commands outside git options", () => {
  // opencode's glob has no escape for `*` and `?`, and reads `\\` as `/`. The shell expands globs only to names
  // that already exist; a backslash outside a git option only spells a plain word, and ls/cat/head/wc
  // have no option that writes or runs a program.
  assert.equal(evaluate(reader.permissions, "shell", "cat a\\b.txt"), "allow");
  assert.equal(evaluate(reader.permissions, "shell", "cat *.md"), "allow");
  assert.equal(evaluate(reader.permissions, "shell", "ls src/a?.ts"), "allow");
});

test("no deny rule names `\\\\`, `*` or `?` as a character (they would become `/` or wildcards)", () => {
  // `*\\*` would match every path with a `/`; `*?*` every non-empty command.
  for (const r of reader.permissions) if (r.action === "shell" && r.effect === "deny" && r.resource !== "*")
    for (const cmd of ["ls", "cat src/a.ts", "git log -1", "git diff -- src/a.ts"]) assert.ok(!matches(r.resource, cmd), `${r.resource} matches ${cmd}`);
});

test("no READ_ONLY_COMMANDS pattern by itself matches a writing command", () => {
  const only = (p: string): Rule[] => [{ action: "shell", resource: "*", effect: "deny" }, { action: "shell", resource: p, effect: "allow" }];
  for (const p of READ_ONLY_COMMANDS) for (const cmd of ["rm -rf x", "git commit -m x", "git push", "touch x", "echo x", "find . -delete", "rg x"])
    assert.equal(evaluate(only(p), "shell", cmd), "deny", `${p} vs ${cmd}`);
});

test("reader prompt: read-only, whole files once, answer when it can", () => {
  assert.match(reader.system, /read-only/i);
  assert.match(reader.system, /whole file/i);
  assert.match(reader.system, /once/i);
  assert.match(reader.system, /answer/i);
});

test("editor by default: edit and write allowed, no shell", () => {
  for (const tool of ["edit", "write"]) assert.equal(evaluate(editor.permissions, tool, "src/a.ts"), "allow", tool);
  for (const cmd of ["npm test", "ls", "touch x"]) assert.equal(evaluate(editor.permissions, "shell", cmd), "deny", cmd);
  assert.match(editor.system, /no shell/i);
});

test("editor session in sandbox mode: edit, write and shell allowed", () => {
  const ed = ({ ...editor, permissions: sessionRules({ shell: "sandbox", allow: [] }) });
  for (const tool of ["edit", "write"]) assert.equal(evaluate(ed.permissions, tool, "src/a.ts"), "allow", tool);
  for (const cmd of ["npm test", "ls > f", "touch x"]) assert.equal(evaluate(ed.permissions, "shell", cmd), "allow", cmd);
  assert.equal(evaluate(ed.permissions, "external_directory", "/x/*"), "deny");
});

test("isolation and editor rules: no edit or write on opencode project config, any case spelling", () => {
  const ed = (pluginAgents() as Record<string, AgentCfg>)["subharness-editor"];
  for (const rules of [sessionRules({ shell: "none", allow: [] }), sessionRules({ shell: "sandbox", allow: [] }), ed.permissions]) {
    const base = [{ action: "edit", resource: "*", effect: "allow" }, { action: "write", resource: "*", effect: "allow" }, ...rules];
    for (const tool of ["edit", "write"]) {
      for (const p of [".opencode", ".opencode/plugin/x.js", "/w/.opencode/plugins/x.ts", "sub/.opencode/tool/t.ts",
        ".OPENCODE/plugin/x.js", "/w/.OpenCode/plugin/x.js", "/w/.oPeNcOdE/opencode.json", ".opencode./plugin/x.js",
        "/w/.opencode /plugin/x.js", "OPENCO~1/plugin/x.js", "/w/openco~1/plugin/x.js", "/w/OPENCO~1.JSO",
        "opencode.json", "opencode.jsonc", "/w/opencode.json", "sub/dir/opencode.jsonc", "OPENCODE.JSON", "/w/OpenCode.JsonC",
        "/w/opencode.json.", ".opencode.json", "/w/.opencode.jsonc"]) {
        assert.equal(evaluate(base, tool, p), "deny", `${tool} ${p}`);
      }
      for (const p of ["src/opencode.ts", "mcp/src/opencode.ts", "docs/opencode.md", "opencode/README.md", "src/a.ts",
        "package.json", "tsconfig.json", ".github/x.yml"]) {
        assert.equal(evaluate(base, tool, p), "allow", `${tool} ${p}`);
      }
    }
  }
});

test("isolation session rules: outside paths always denied, shell denied in none mode", () => {
  const off = sessionRules({ shell: "none", allow: [] }), on = sessionRules({ shell: "sandbox", allow: [] });
  for (const rules of [off, on]) {
    for (const tool of ["edit", "write"]) {
      for (const p of [".git", ".git/config", "/w/.git", "/w/.git/hooks/x", "sub/.git", "sub/.git/config",
        ".GIT", ".Git", "/w/.gIT/config", "sub/.GiT", "GIT~1", "/w/git~1/config", ".git.", "/w/.GIT./HEAD"]) {
        assert.equal(evaluate([{ action: tool, resource: "*", effect: "allow" }, ...rules], tool, p), "deny", `${tool} ${p}`);
      }
      for (const p of ["src/a.ts", ".gitignore", "x.git"]) assert.equal(evaluate([{ action: tool, resource: "*", effect: "allow" }, ...rules], tool, p), "allow", `${tool} ${p}`);
    }
    assert.equal(evaluate(rules, "external_directory", "/x/*"), "deny");
    for (const tool of ["execute", "webfetch", "websearch"]) assert.equal(evaluate(rules, tool, "*"), "deny", tool);
  }
  assert.equal(evaluate(off, "shell", "npm test"), "deny");
  assert.equal(evaluate(on, "shell", "npm test"), "allow");
  // session rules come after the agent's own, so they win over build's default allows
  assert.equal(evaluate([{ action: "shell", resource: "*", effect: "allow" }, ...off], "shell", "touch x"), "deny");
});

test("editor: paths outside its directory, execute and the web are denied, in both shell modes", () => {
  const withShell = ({ ...editor, permissions: sessionRules({ shell: "sandbox", allow: [] }) });
  for (const ed of [editor, withShell]) {
    assert.equal(evaluate(ed.permissions, "external_directory", "/home/u/repo/*"), "deny");
    for (const tool of ["edit", "write"]) {
      assert.equal(evaluate(ed.permissions, tool, "/w/.git"), "deny", tool);
      assert.equal(evaluate(ed.permissions, tool, ".git/config"), "deny", tool);
      assert.equal(evaluate(ed.permissions, tool, "src/a.ts"), "allow", tool);
    }
    for (const tool of ["execute", "webfetch", "websearch"]) assert.equal(evaluate(ed.permissions, tool, "*"), "deny", tool);
  }
});

test("editor prompt: names both working directories (it runs with worktree true or false), only the brief, never pushes, stays in its directory", () => {
  assert.doesNotMatch(editor.system, /isolated worktree/i, "it also runs in cwd, so it must not claim a worktree");
  assert.match(editor.system, /separate git worktree/i);
  assert.match(editor.system, /project directory itself/i);
  assert.match(editor.system, /only what the brief asks/i);
  assert.match(editor.system, /never push/i);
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

// ---- shell modes (task 2) ----
const modeRules = (shell: "none" | "sandbox" | "allowlist" | "unsandboxed", allow: string[] = []) => sessionRules({ shell, allow });

test("none denies shell", () => {
  for (const rules of [modeRules("none"), editorRules({ shell: "none", allow: ["npm test"] })])
    for (const cmd of ["npm test", "ls", "git commit -m x"]) assert.equal(evaluate(rules, "shell", cmd), "deny", cmd);
});

test("sandbox and unsandboxed allow shell *", () => {
  for (const m of ["sandbox", "unsandboxed"] as const)
    for (const cmd of ["npm test", "ls > f", "touch x"]) assert.equal(evaluate(modeRules(m), "shell", cmd), "allow", `${m} ${cmd}`);
});

test("allowlist allows only listed", () => {
  const rules = modeRules("allowlist", ["npm test", "npm run *"]);
  for (const cmd of ["npm test", "npm run build"]) assert.equal(evaluate(rules, "shell", cmd), "allow", cmd);
  for (const cmd of ["rm -rf x", "npm install", "touch x"]) assert.equal(evaluate(rules, "shell", cmd), "deny", cmd);
  assert.equal(evaluate(modeRules("allowlist", []), "shell", "npm test"), "deny");
});

test("editor allows git commit; still denies push, history changes, .git, .opencode and opencode.json edits", () => {
  for (const m of ["sandbox", "unsandboxed"] as const) {
    const rules = editorRules({ shell: m, allow: [] });
    for (const cmd of ["git add -A", "git commit -m msg", "git status"]) assert.equal(evaluate(rules, "shell", cmd), "allow", `${m} ${cmd}`);
    for (const cmd of ["git push", "git push origin main", "git rebase main", "git reset --hard HEAD~1", "git checkout other",
      "git switch -c x", "git branch x"]) assert.equal(evaluate(rules, "shell", cmd), "deny", `${m} ${cmd}`);
    for (const tool of ["edit", "write"]) for (const p of [".git/config", "/w/.git/hooks/x", ".opencode/plugin/x.js", "opencode.json", "opencode.jsonc"])
      assert.equal(evaluate(rules, tool, p), "deny", `${m} ${tool} ${p}`);
  }
  assert.equal(evaluate(modeRules("allowlist", ["*"]), "shell", "git push"), "deny");
});

test("editor prompt allows commits", () => {
  assert.doesNotMatch(editor.system, /never commit/i);
  assert.match(editor.system, /git add/);
  assert.match(editor.system, /git commit/);
  assert.match(editor.system, /never push/i);
  assert.match(editor.system, /brief says not to commit/i);
  assert.match(editor.system, /cannot run commands or commit/i);
});

test("reader allows git diff range", () => {
  for (const cmd of ["git diff HEAD~1..HEAD", "git log --stat main...HEAD", "git diff -U5 A..B", "git log HEAD~3..HEAD", "git diff --stat HEAD~2"])
    assert.equal(evaluate(reader.permissions, "shell", cmd), "allow", cmd);
});

test("reader still refuses ../ args", () => {
  for (const cmd of ["cat ../x", "git diff ../a b", "git diff HEAD~1..HEAD ../x", "cat ~/.ssh/id_rsa", "git diff ~/x", "ls ~", "cat a/../../x", "git log ..HEAD"])
    assert.equal(evaluate(reader.permissions, "shell", cmd), "deny", cmd);
});

test("reader reads .superpowers", () => {
  const rules = effective(reader.permissions);
  for (const p of [".superpowers/x.md", "/w/.superpowers/sdd/x.md", ".github/x", "/w/.github/workflows/check.yml", "/w/.gitignore"])
    assert.equal(evaluate(rules, "read", p), "allow", p);
});

test("reader denies .git and .env", () => {
  const rules = effective(reader.permissions);
  for (const p of [".git/config", "/w/.git/HEAD", "/w/.GIT/refs/heads/main", ".env.local", "/w/.env", ".opencode/plugin/x.js", "/w/.OpenCode/opencode.json"])
    assert.equal(evaluate(rules, "read", p), "deny", p);
});
