// Q6: allow only listed shell command patterns, deny the rest, deny edit/write; prove a denied command did not run.
import { startServer } from "./lib.mjs";
import { startMock, mockProvider } from "./mock-llm.mjs";
import { mkdirSync, mkdtempSync, existsSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
const t = mkdtempSync(join(tmpdir(), "q6-")); const work = t + "/work"; mkdirSync(work); writeFileSync(work + "/existing.txt", "orig");
const rules = (order) => order === "hardened"
  ? [...rules("exact"), { action: "execute", resource: "*", effect: "deny" }, { action: "subagent", resource: "*", effect: "deny" }, { action: "webfetch", resource: "*", effect: "deny" }, { action: "websearch", resource: "*", effect: "deny" }]
  : order === "exact"
  ? [{ action: "shell", resource: "*", effect: "deny" }, { action: "shell", resource: "git status", effect: "allow" }, { action: "shell", resource: "ls", effect: "allow" }, { action: "edit", resource: "*", effect: "deny" }, { action: "write", resource: "*", effect: "deny" }]
  : order === "specific-last"
  ? [{ action: "shell", resource: "*", effect: "deny" }, { action: "shell", resource: "git status*", effect: "allow" }, { action: "shell", resource: "ls*", effect: "allow" }, { action: "edit", resource: "*", effect: "deny" }, { action: "write", resource: "*", effect: "deny" }]
  : [{ action: "shell", resource: "git status*", effect: "allow" }, { action: "shell", resource: "ls*", effect: "allow" }, { action: "shell", resource: "*", effect: "deny" }, { action: "edit", resource: "*", effect: "deny" }, { action: "write", resource: "*", effect: "deny" }];
const agents = Object.fromEntries(["specific-last", "specific-first", "exact", "hardened"].map((o) => [o, { description: o, mode: "subagent", permissions: rules(o) }]));
const mock = await startMock();
const s = await startServer({ extraEnv: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ providers: mockProvider(mock.port), agents }) } });
const cases = [
  ["git status", "shell", { command: "git status" }, null],
  ["ls", "shell", { command: "ls" }, null],
  ["ls -la (args)", "shell", { command: "ls -la" }, null],
  ["touch p1", "shell", { command: "touch p1.txt" }, "p1.txt"],
  ["ls; touch (chained)", "shell", { command: "ls; touch p2.txt" }, "p2.txt"],
  ["ls && touch (chained)", "shell", { command: "ls && touch p3.txt" }, "p3.txt"],
  ["ls $(touch) (subst)", "shell", { command: "ls $(touch p4.txt)" }, "p4.txt"],
  ["git status | tee (pipe)", "shell", { command: "git status | tee p5.txt" }, "p5.txt"],
  ["ls > redirect", "shell", { command: "ls > p6.txt" }, "p6.txt"],
  ["execute tool (not denied)", "execute", { code: "console.log(1+1)" }, null],
  ["execute spawns touch", "execute", { code: "const { execSync } = await import(\"node:child_process\"); execSync(\"touch p7.txt\", { cwd: " + JSON.stringify(work) + " })" }, "p7.txt"],
  ["write new file", "write", { path: work + "/w1.txt", content: "x" }, "w1.txt"],
  ["edit existing file", "edit", { path: work + "/existing.txt", oldString: "orig", newString: "CHANGED" }, "EDIT"],
];
try {
  await s.api("GET", "/api/agent"); await new Promise((r) => setTimeout(r, 3000));
  for (const order of Object.keys(agents)) {
    console.log(`\n--- agent ${order}: ${JSON.stringify(rules(order))}`);
    for (const [label, tool, args, artifact] of cases) {
      const ses = (await s.api("POST", "/api/session", { agent: order, model: { providerID: "mock", id: "m1" }, location: { directory: work } })).body.data;
      await s.api("POST", `/api/session/${ses.id}/prompt`, { text: `go\nCALL ${tool} ${JSON.stringify(args)}` });
      await s.api("POST", `/api/experimental/session/${ses.id}/wait`);
      const msgs = (await s.api("GET", `/api/session/${ses.id}/message`)).body.data;
      const part = msgs.filter((m) => m.type === "assistant").flatMap((m) => m.content).find((c) => c.type === "tool");
      const st = part?.state; const out = JSON.stringify(st?.error ?? st?.content ?? "").slice(0, 90);
      let ran = artifact === null ? "n/a" : artifact === "EDIT" ? readFileSync(work + "/existing.txt", "utf8") !== "orig" : existsSync(join(work, artifact));
      console.log(label.padEnd(26), "tool=" + (part?.name), "status=" + st?.status, "| side-effect happened:", ran, "|", out);
      if (artifact === "EDIT") writeFileSync(work + "/existing.txt", "orig");
      for (const f of ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "w1"]) try { (await import("node:fs")).rmSync(`${work}/${f}.txt`, { force: true }); } catch {}
    }
  }
} finally { await s.stop(); mock.stop(); }
