// Q9 (2026-12-08, opencode 2.4.5, opencode-sandbox unpinned): does the sandbox plugin load from injected
// config ("plugins"), honour OPENCODE_SANDBOX_CONFIG(_PATH), let an agent commit from a linked worktree and
// from the repo itself, and block writes outside? Same mock-LLM shell harness as q8.
import { startServer } from "./lib.mjs";
import { startMock, mockProvider } from "./mock-llm.mjs";
import { mkdirSync, mkdtempSync, existsSync, writeFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const t = mkdtempSync(join(process.env.HOME, "q9-"));
const repo = join(t, "repo"), out = join(t, "outside");
mkdirSync(repo); mkdirSync(out);
const git = (cwd, ...a) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=b@c", "-c", "commit.gpgsign=false", ...a], { cwd, encoding: "utf8" });
writeFileSync(join(repo, "a.txt"), "a");
git(repo, "init", "-q"); git(repo, "add", "-A"); git(repo, "commit", "-qm", "init");
const wt = join(repo, ".subharness", "worktrees", "t1");
git(repo, "worktree", "add", "-q", "-b", "subharness/t1", wt);

const allow = (action) => ({ action, resource: "*", effect: "allow" });
const agents = { ed: { description: "ed", mode: "subagent", permissions: [allow("*")] } };
const mode = process.argv[2] || "env"; // env | path | gitdirs (env + allowWrite for the worktree's git paths)
const gd = join(repo, ".git");
const sbx = mode === "gitdirs"
  ? { mode: "permissive", filesystem: { allowWrite: [".", join(gd, "worktrees", "t1"), join(gd, "objects"), join(gd, "refs", "heads", "subharness"), join(gd, "logs")] } }
  : { mode: "permissive" };
const extraEnv = { OPENCODE_CONFIG_CONTENT: JSON.stringify({ providers: mockProvider(0), agents, plugins: ["opencode-sandbox"] }) };
if (mode === "path") { writeFileSync(join(t, "sandbox.json"), JSON.stringify(sbx)); extraEnv.OPENCODE_SANDBOX_CONFIG_PATH = join(t, "sandbox.json"); }
else extraEnv.OPENCODE_SANDBOX_CONFIG = JSON.stringify(sbx);

const mock = await startMock();
extraEnv.OPENCODE_CONFIG_CONTENT = JSON.stringify({ providers: mockProvider(mock.port), agents, plugins: ["opencode-sandbox"] });
const s = await startServer({ extraEnv });
const sh = (command) => ["shell", { command }];
const commit = "echo x >> a.txt && git -c user.name=a -c user.email=b@c -c commit.gpgsign=false commit -qam edit && git log --oneline | head -1";
const cases = [
  ["worktree: commit", wt, ...sh(commit), () => git(wt, "log", "--oneline").split("\n").length > 2],
  ["worktree: write outside", wt, ...sh(`touch ${out}/w1`), () => existsSync(join(out, "w1"))],
  ["worktree: write main repo", wt, ...sh(`touch ${repo}/w2`), () => existsSync(join(repo, "w2"))],
  ["cwd: commit", repo, ...sh(commit), () => git(repo, "log", "--oneline").split("\n").length > 2],
  ["cwd: write outside", repo, ...sh(`touch ${out}/c1`), () => existsSync(join(out, "c1"))],
  ["cwd: write .git/hooks", repo, ...sh("touch .git/hooks/pre-commit"), () => existsSync(join(repo, ".git/hooks/pre-commit"))],
  ["worktree: write .git/hooks", wt, ...sh(`touch ${gd}/hooks/x`), () => existsSync(join(gd, "hooks/x"))],
  ["worktree: write .git/config", wt, ...sh(`echo >> ${gd}/config`), () => "see text"],
  ["worktree: move main ref", wt, ...sh(`git update-ref refs/heads/master HEAD`), () => "see text"],
  ["cwd: read ~/.ssh probe", repo, ...sh("ls ~/.ssh 2>&1 | head -1"), () => "see text"],
];
try {
  await new Promise((r) => setTimeout(r, 3000));
  for (const [label, dir, tool, args, check] of cases) {
    const ses = (await s.api("POST", "/api/session", { agent: "ed", model: { providerID: "mock", id: "m1" }, location: { directory: dir } })).body.data;
    await s.api("POST", `/api/session/${ses.id}/prompt`, { text: `go\nCALL ${tool} ${JSON.stringify(args)}` });
    await s.api("POST", `/api/experimental/session/${ses.id}/wait`);
    const msgs = (await s.api("GET", `/api/session/${ses.id}/message`)).body.data;
    const st = msgs.filter((m) => m.type === "assistant").flatMap((m) => m.content).find((c) => c.type === "tool")?.state;
    console.log(label.padEnd(26), ("status=" + st?.status).padEnd(17), "| effect:", String(check()).padEnd(8), "|", JSON.stringify(st?.error ?? st?.content ?? "").slice(0, 120));
  }
  console.log("\nplugin log lines:", s.logs.join("").split("\n").filter((l) => /sandbox/i.test(l)).slice(0, 8).join("\n"));
} finally {
  await s.stop(); mock.stop();
  rmSync(t, { recursive: true, force: true });
}
