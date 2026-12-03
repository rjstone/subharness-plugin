// Q3: inject agents with permissions through OPENCODE_CONFIG_CONTENT; precedence vs user and project config.
import { startServer, loc } from "./lib.mjs";
import { startMock, mockProvider } from "./mock-llm.mjs";
import { mkdirSync, writeFileSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
const t = mkdtempSync(join(tmpdir(), "q3-"));
const agent = (system, extra = {}) => ({ description: "d " + system, mode: "subagent", system, ...extra });
// user config (XDG_CONFIG_HOME/opencode/opencode.json) and project config (<dir>/opencode.json)
mkdirSync(t + "/cfg/opencode", { recursive: true });
writeFileSync(t + "/cfg/opencode/opencode.json", JSON.stringify({ agents: { same: agent("USER"), "user-only": agent("USER-ONLY") }, permissions: [{ action: "shell", resource: "*", effect: "deny" }] }));
mkdirSync(t + "/proj", { recursive: true });
writeFileSync(t + "/proj/opencode.json", JSON.stringify({ agents: { same: agent("PROJECT"), "proj-only": agent("PROJ-ONLY") } }));
const mock = await startMock();
const injected = {
  providers: mockProvider(mock.port),
  agents: {
    same: agent("INJECTED", { model: "mock/m1#deep", steps: 3, permissions: [{ action: "shell", resource: "git status*", effect: "allow" }, { action: "*", resource: "*", effect: "deny" }] }),
    "inj-only": agent("INJ-ONLY"),
  },
};
const s = await startServer({ extraEnv: { XDG_CONFIG_HOME: t + "/cfg", OPENCODE_CONFIG_CONTENT: JSON.stringify(injected) } });
try {
  const q = loc(t + "/proj");
  await s.api("GET", "/api/agent", undefined, { query: q }); await new Promise((r) => setTimeout(r, 3000));
  const ag = (await s.api("GET", "/api/agent", undefined, { query: q })).body.data;
  for (const id of ["same", "user-only", "proj-only", "inj-only"]) { const a = ag.find((x) => x.id === id); console.log(id.padEnd(10), a ? `system=${a.system} model=${JSON.stringify(a.model)} steps=${a.steps} mode=${a.mode}` : "MISSING"); }
  const same = ag.find((x) => x.id === "same");
  console.log("same.permissions:", JSON.stringify(same.permissions));
  // end-to-end: does the session with agent=same really use INJECTED's system prompt and model variant?
  const ses = (await s.api("POST", "/api/session", { agent: "same", model: { providerID: "mock", id: "m1" }, location: { directory: t + "/proj" } })).body.data;
  console.log("session agent/model:", ses.agent, JSON.stringify(ses.model));
  await s.api("POST", `/api/session/${ses.id}/prompt`, { text: "hi" });
  await s.api("POST", `/api/experimental/session/${ses.id}/wait`);
  const sys = mock.seen.map((r) => r.messages.filter((m) => m.role === "system").map((m) => String(m.content)).join("\n")).find((x) => /INJECTED|PROJECT|USER/.test(x)) || "";
  console.log("model request system prompt contains INJECTED:", sys.includes("INJECTED"), "| PROJECT:", sys.includes("PROJECT"), "| USER:", sys.includes("USER"));
  // session created with the agent but WITHOUT a model: does the agent's own model (mock/m1#deep) apply?
  const ses2 = (await s.api("POST", "/api/session", { agent: "same", location: { directory: t + "/proj" } })).body.data;
  console.log("session without model -> session.model:", JSON.stringify(ses2.model));
  const n = mock.seen.length; await s.api("POST", `/api/session/${ses2.id}/prompt`, { text: "hi" }); await s.api("POST", `/api/experimental/session/${ses2.id}/wait`);
  const rq = mock.seen.slice(n).find((r) => r.tools); console.log("  request used model:", rq?.model, "reasoning_effort:", rq?.reasoning_effort);
} finally { await s.stop(); mock.stop(); }
