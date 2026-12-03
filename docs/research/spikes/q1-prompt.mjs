// Q1: choose provider/model + variant + agent for a prompt. Spec: POST /api/session/{id}/prompt takes
// {text, files, agents, skills, metadata, delivery, resume, id} only -> model/variant/agent are SESSION level.
import { startServer } from "./lib.mjs";
import { startMock, mockProvider } from "./mock-llm.mjs";
const mock = await startMock();
const cfg = { providers: mockProvider(mock.port), agents: { rev: { description: "r", mode: "subagent", system: "REV-SYSTEM", permissions: [] } } };
const s = await startServer({ extraEnv: { OPENCODE_CONFIG_CONTENT: JSON.stringify(cfg) } });
const lastReq = () => mock.seen.filter((r) => r.tools).at(-1);
const run = async (id, text = "hi") => { const n = mock.seen.length; await s.api("POST", `/api/session/${id}/prompt`, { text }); await s.api("POST", `/api/experimental/session/${id}/wait`); return mock.seen.slice(n).find((r) => r.tools) || mock.seen.slice(n).at(-1); };
try {
  await s.api("GET", "/api/agent"); await new Promise((r) => setTimeout(r, 3000));
  // A. everything on session create
  const c = await s.api("POST", "/api/session", { agent: "rev", model: { providerID: "mock", id: "m1", variant: "deep" } });
  console.log("A create:", c.status, JSON.stringify({ agent: c.body.data.agent, model: c.body.data.model }));
  const id = c.body.data.id;
  let r = await run(id);
  console.log("A request -> model:", r.model, "reasoning_effort:", r.reasoning_effort, "| system has REV-SYSTEM:", r.messages.some((m) => m.role === "system" && String(m.content).includes("REV-SYSTEM")));
  // B. switch variant / model / agent between prompts
  console.log("B switchModel:", (await s.api("POST", `/api/session/${id}/model`, { model: { providerID: "mock", id: "m1", variant: "fast" } })).status);
  r = await run(id); console.log("B request -> model:", r.model, "reasoning_effort:", r.reasoning_effort);
  console.log("B switchModel m2:", (await s.api("POST", `/api/session/${id}/model`, { model: { providerID: "mock", id: "m2" } })).status);
  r = await run(id); console.log("B request -> model:", r.model, "reasoning_effort:", r.reasoning_effort);
  console.log("B switchAgent build:", (await s.api("POST", `/api/session/${id}/agent`, { agent: "build" })).status);
  r = await run(id); console.log("B request system has REV-SYSTEM after switch to build:", r.messages.some((m) => m.role === "system" && String(m.content).includes("REV-SYSTEM")));
  const msgs = (await s.api("GET", `/api/session/${id}/message`)).body.data.filter((m) => m.type === "assistant");
  console.log("assistant messages carry agent+model:", JSON.stringify(msgs.map((m) => [m.agent, m.model.id, m.model.variant])));
  // C. do per-prompt overrides exist?
  for (const extra of [{ model: { providerID: "mock", id: "m2" } }, { agent: "rev" }, { variant: "fast" }]) {
    const p = await s.api("POST", `/api/session/${id}/prompt`, { text: "x", ...extra });
    console.log("C prompt with extra", Object.keys(extra)[0], "->", p.status, JSON.stringify(p.body).slice(0, 160));
  }
  // D. unknown model / unknown agent on create
  const bad = await s.api("POST", "/api/session", { model: { providerID: "nope", id: "x" } }); console.log("D unknown provider ->", bad.status, JSON.stringify(bad.body).slice(0, 200));
  const bad2 = await s.api("POST", "/api/session", { agent: "does-not-exist" }); console.log("D unknown agent ->", bad2.status, JSON.stringify(bad2.body).slice(0, 200));
  const bad3 = await s.api("POST", "/api/session", { model: { providerID: "mock", id: "m1", variant: "nope" } }); console.log("D unknown variant ->", bad3.status, JSON.stringify(bad3.body).slice(0, 200));
} finally { await s.stop(); mock.stop(); }
