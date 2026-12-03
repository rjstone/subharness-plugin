// Q4: sessions in different directories run concurrently on ONE server, each with its own cwd.
import { startServer } from "./lib.mjs";
import { startMock, mockProvider } from "./mock-llm.mjs";
import { mkdtempSync, mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
const t = realpathSync(mkdtempSync(join(tmpdir(), "q4-")));
const dirs = ["a", "b", "c"].map((n) => { mkdirSync(join(t, n)); return join(t, n); });
const mock = await startMock();
const s = await startServer({ extraEnv: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ providers: mockProvider(mock.port) }) } });
const T = 2000; // each model response is delayed by SLEEP ms; a turn with one tool call = 2 model responses
const text = `go\nSLEEP ${T}\nCALL shell {"command":"pwd"}\nTEXT finished`;
const turn = async (dir) => {
  const ses = (await s.api("POST", "/api/session", { model: { providerID: "mock", id: "m1" }, location: { directory: dir } })).body.data;
  const t0 = Date.now();
  await s.api("POST", `/api/session/${ses.id}/prompt`, { text });
  const w = await s.api("POST", `/api/experimental/session/${ses.id}/wait`);
  const msgs = (await s.api("GET", `/api/session/${ses.id}/message`)).body.data;
  const tool = msgs.filter((m) => m.type === "assistant").flatMap((m) => m.content).find((c) => c.type === "tool");
  return { dir, ms: Date.now() - t0, wait: w.status, sessionDir: ses.location.directory, pwd: tool?.state?.content?.map((c) => c.text).join("").trim(), outcome: msgs.find((m) => m.type === "idle")?.outcome };
};
try {
  await s.api("GET", "/api/agent"); await new Promise((r) => setTimeout(r, 3000));
  const one = await turn(dirs[0]); console.log("single turn:", one.ms, "ms");
  const t0 = Date.now();
  const res = await Promise.all(dirs.map(turn));
  const wall = Date.now() - t0;
  for (const r of res) console.log(JSON.stringify(r));
  console.log(`3 concurrent turns in 3 directories: wall ${wall} ms vs ${one.ms * 3} ms if serialized -> concurrent: ${wall < one.ms * 2}`);
  console.log("each shell ran in its own session directory:", res.every((r) => r.pwd === r.dir));
  console.log("GET /api/session/active shape:", JSON.stringify((await s.api("GET", "/api/session/active")).body).slice(0, 200));
} finally { await s.stop(); mock.stop(); }
