// Q5: GET /api/event (SSE) - which event types/fields give step count, file edits, compactions, text, idle, errors.
import { startServer, collectEvents } from "./lib.mjs";
import { startMock, mockProvider } from "./mock-llm.mjs";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
const t = realpathSync(mkdtempSync(join(tmpdir(), "q5-"))); writeFileSync(t + "/f.txt", "orig");
const mock = await startMock();
const cfg = { providers: mockProvider(mock.port), agents: {
  limited: { description: "l", mode: "subagent", steps: 2, permissions: [] },
  asker: { description: "a", mode: "subagent", permissions: [{ action: "shell", resource: "*", effect: "ask" }] } } };
const s = await startServer({ extraEnv: { OPENCODE_CONFIG_CONTENT: JSON.stringify(cfg) } });
const brief = (e, n = 420) => JSON.stringify(e, (k, v) => typeof v === "string" && v.length > 60 ? v.slice(0, 60) + "..." : v).slice(0, n);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  await s.api("GET", "/api/agent"); await sleep(3000);
  const ev = collectEvents(s); await sleep(300);
  const mk = async (extra = {}) => (await s.api("POST", "/api/session", { model: { providerID: "mock", id: "m1" }, location: { directory: t }, ...extra })).body.data;
  const start = (id, text) => s.api("POST", `/api/session/${id}/prompt`, { text });
  const wait = (id) => s.api("POST", `/api/experimental/session/${id}/wait`);
  const turn = async (id, text) => { await start(id, text); await wait(id); await sleep(300); };
  const mark = () => { const n = ev.events.length; return () => ev.events.slice(n); };
  const only = (list, id, types) => list.filter((e) => e.data?.sessionID === id && (!types || types.some((x) => e.type.startsWith(x))));

  // 1. normal turn: write + edit + shell + text
  const a = await mk(); let get = mark();
  await turn(a.id, `go\nCALL write ${JSON.stringify({ path: t + "/new.txt", content: "hello" })}\nCALL edit ${JSON.stringify({ path: t + "/f.txt", oldString: "orig", newString: "new" })}\nCALL shell {"command":"echo hi"}\nTEXT final answer`);
  const e1 = only(get(), a.id);
  console.log("== 1. turn: write + edit + shell + text. Session events in order (type: key fields)");
  for (const e of e1) {
    const d = e.data; const f = [];
    if (d.name) f.push("name=" + d.name); if (d.input) f.push("input=" + JSON.stringify(d.input).slice(0, 90)); if (d.finish) f.push("finish=" + d.finish);
    if (d.delta !== undefined && typeof d.delta === "string") f.push("delta=" + JSON.stringify(d.delta)); if (d.text !== undefined && e.type.includes("text")) f.push("text=" + JSON.stringify(d.text));
    if (d.assistantMessageID) f.push("msg=" + d.assistantMessageID.slice(-6)); if (d.agent) f.push("agent=" + d.agent);
    if (e.type === "session.tool.success") f.push("content=" + JSON.stringify(d.content).slice(0, 110) + (d.metadata ? " metadata=" + JSON.stringify(d.metadata).slice(0, 160) : ""));
    console.log("  " + e.type.padEnd(30), f.join(" "));
  }
  console.log("  step count = number of session.step.started:", e1.filter((e) => e.type === "session.step.started").length, "| tool calls = session.tool.called:", e1.filter((e) => e.type === "session.tool.called").length);
  const diff = await s.api("GET", `/api/session/${a.id}/diff`); console.log("  GET /api/session/{id}/diff ->", diff.status, brief(diff.body, 600));
  console.log("  filesystem.changed events (global, no sessionID):", JSON.stringify(get().filter((e) => e.type === "filesystem.changed").map((e) => e.data)).slice(0, 300));

  // 2. native steps limit
  const b = await mk({ agent: "limited" }); get = mark();
  await turn(b.id, `go\n${Array(6).fill('CALL shell {"command":"echo s"}').join("\n")}`);
  const mb = (await s.api("GET", `/api/session/${b.id}/message`)).body.data;
  console.log("\n== 2. agent steps=2, model wants 6 tool calls: steps run =", only(get(), b.id, ["session.step.started"]).length, "| terminal event:", only(get(), b.id, ["session.execution"]).map((e) => e.type).join(","), "| idle message:", brief(mb.find((m) => m.type === "idle"), 200));

  // 3. successful compaction
  const c = await mk(); await turn(c.id, "hello"); get = mark();
  const cp = await s.api("POST", `/api/session/${c.id}/compact`, {}); await wait(c.id); await sleep(800);
  console.log("\n== 3. POST /api/session/{id}/compact ->", cp.status);
  for (const e of only(get(), c.id, ["session.compaction", "session.execution"])) console.log("  " + e.type.padEnd(30), brief(e.data, 260));
  console.log("  message: ", brief((await s.api("GET", `/api/session/${c.id}/message`)).body.data.find((m) => m.type === "compaction"), 300));

  // 4. provider error (400 = not retried)
  const d = await mk(); get = mark(); await turn(d.id, "go\nFAIL 400");
  console.log("\n== 4. provider HTTP 400 (5xx is retried with backoff: a 500 kept wait() open ~88 s in an earlier run)");
  for (const e of only(get(), d.id)) console.log("  " + e.type.padEnd(30), brief(e.data, 300));
  console.log("  idle message:", brief((await s.api("GET", `/api/session/${d.id}/message`)).body.data.find((m) => m.type === "idle"), 400));

  // 5. a rule with effect "ask": what a headless subagent sees
  const k = await mk({ agent: "asker" }); get = mark();
  await start(k.id, 'go\nCALL shell {"command":"echo ask"}'); await sleep(2500);
  console.log("\n== 5. permission effect 'ask' (no human): events:");
  for (const e of only(get(), k.id, ["permission", "session.tool", "session.execution"])) console.log("  " + e.type.padEnd(30), brief(e.data, 300));
  const pend = await s.api("GET", `/api/session/${k.id}/permission`); console.log("  GET /api/session/{id}/permission ->", pend.status, brief(pend.body, 400));
  await s.api("POST", `/api/session/${k.id}/interrupt`);
  await ev.stop();
} finally { await s.stop(); mock.stop(); }
