// Deterministic OpenAI-compatible mock LLM (POST /v1/chat/completions, SSE).
// The free opencode models were rate-limited (provider.free-limit) when these spikes ran,
// so tool-using behaviour is driven by this mock instead of a real model.
// Script the model from the latest user message with directive lines:
//   CALL <tool> <json-args>   one tool call per model step, in order
//   SLEEP <ms>                delay each model response
//   TEXT <final text>         final assistant text (default "done")
//   FAIL <status>             respond with that HTTP status and an error body
// Step N of a turn = number of tool results after the latest user message.
import http from "node:http";

export function startMock({ onRequest } = {}) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let body = ""; req.on("data", (c) => body += c);
    req.on("end", async () => {
      if (req.method !== "POST" || !req.url.endsWith("/chat/completions")) { res.writeHead(404).end("{}"); return; }
      const j = JSON.parse(body); seen.push(j); onRequest?.(j);
      const msgs = j.messages;
      let li = -1; for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].role === "user") { li = i; break; }
      const userText = typeof msgs[li]?.content === "string" ? msgs[li].content : JSON.stringify(msgs[li]?.content);
      const step = msgs.slice(li + 1).filter((m) => m.role === "tool").length;
      const calls = [...userText.matchAll(/^CALL (\S+) (.*)$/gm)].map((m) => ({ name: m[1], args: m[2] }));
      const sleep = Number(/^SLEEP (\d+)$/m.exec(userText)?.[1] || 0);
      const SUMMARY = "## Objective\n- test\n\n## Requirements\n- (none)\n\n## Decisions\n- (none)\n\n## Work State\n### Completed\n- (none)\n\n### Active\n- (none)\n\n### Blocked\n- (none)\n\n## Next Move\n1. (none)\n\n## Relevant Files\n- (none)\n\n## Important Context\n- (none)";
      const text = userText.includes("MUST summarize the conversation") ? SUMMARY : (/^TEXT (.*)$/m.exec(userText)?.[1] || "done").replaceAll("\\n", "\n");
      const fail = /^FAIL (\d+)$/m.exec(userText)?.[1];
      if (fail) { res.writeHead(Number(fail), { "content-type": "application/json" }); res.end(JSON.stringify({ error: { message: "mock failure", type: "mock_error" } })); return; }
      if (sleep) await new Promise((r) => setTimeout(r, sleep));
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (delta, finish) => res.write("data: " + JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: j.model, choices: [{ index: 0, delta, finish_reason: finish ?? null }] }) + "\n\n");
      send({ role: "assistant", content: "" });
      if (step < calls.length) {
        const c = calls[step];
        send({ tool_calls: [{ index: 0, id: "call_" + step + "_" + Math.random().toString(36).slice(2, 8), type: "function", function: { name: c.name, arguments: c.args } }] });
        send({}, "tool_calls");
      } else { send({ content: text }); send({}, "stop"); }
      res.write("data: " + JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: j.model, choices: [], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } }) + "\n\n");
      res.end("data: [DONE]\n\n");
    });
  });
  return new Promise((resolve) => srv.listen(0, "127.0.0.1", () => resolve({ port: srv.address().port, seen, stop: () => srv.close() })));
}

// provider block for OPENCODE_CONFIG_CONTENT (`providers`, v2 schema)
export const mockProvider = (port) => ({ mock: { name: "Mock", package: "@opencode/ai/providers/openai-compatible", settings: { apiKey: "x", baseURL: `http://127.0.0.1:${port}/v1` }, models: { m1: { name: "Mock 1", capabilities: { tools: true, input: ["text"], output: ["text"] }, limit: { context: 200000, output: 8000 }, variants: [{ id: "fast", settings: { reasoningEffort: "low" } }, { id: "deep", settings: { reasoningEffort: "high" } }] }, m2: { name: "Mock 2", capabilities: { tools: true, input: ["text"], output: ["text"] }, limit: { context: 200000, output: 8000 } } } } });
