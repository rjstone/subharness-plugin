// Q0: try each free opencode model once with a tiny prompt (model + variant chosen on session create).
// Result when this was run (2026-12-03, sandbox behind the shared proxy): every model answered with
// idle.outcome=failed, error.type=provider.free-limit (HTTP 429, retryAfterMs ~ 13 h), tidepool: provider.invalid-request.
// Hence the tool-driven spikes (q1, q3-q6) run against mock-llm.mjs instead.
import { startServer } from "./lib.mjs";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const s = await startServer();
try {
  let models = []; for (let i = 0; i < 60 && !models.length; i++) { models = (await s.api("GET", "/api/model")).body.data; if (!models.length) await sleep(250); }
  const free = models.filter((m) => m.providerID === "opencode" && m.cost.every((c) => c.input === 0 && c.output === 0));
  for (const m of free) {
    const ses = (await s.api("POST", "/api/session", { model: { providerID: "opencode", id: m.id, ...(m.variants[0] ? { variant: m.variants[0].id } : {}) } })).body.data;
    await s.api("POST", `/api/session/${ses.id}/prompt`, { text: "Reply with the single word OK." });
    await s.api("POST", `/api/experimental/session/${ses.id}/wait`);
    const msgs = (await s.api("GET", `/api/session/${ses.id}/message`)).body.data;
    const a = msgs.find((x) => x.type === "assistant"), idle = msgs.find((x) => x.type === "idle");
    console.log(m.id.padEnd(30), "idle:", idle?.outcome, "| finish:", a?.finish, "| error:", a?.error?.type ?? "-", "| text:", JSON.stringify(a?.content?.find((c) => c.type === "text")?.text ?? null));
  }
} finally { await s.stop(); }
