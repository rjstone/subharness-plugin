// Shared helpers for the opencode v2 spikes: plain fetch, no dependencies.
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const FREE_MODEL = { providerID: "opencode", id: process.env.SPIKE_MODEL || "deepseek-v4.1-flash-free" };

// Start a PRIVATE `opencode serve` on a random port with an isolated state tree.
// extraEnv overrides/extends the environment. Returns {base, password, root, headers, api, stop, logs}.
export async function startServer({ extraEnv = {}, isolate = true, port, root: rootOpt } = {}) {
  const root = rootOpt || mkdtempSync(join(tmpdir(), "spike-"));
  mkdirSync(root, { recursive: true });
  const password = "spike-" + Math.random().toString(36).slice(2);
  port = port || 40000 + Math.floor(Math.random() * 20000);
  const env = { ...process.env, OPENCODE_PASSWORD: password, ...(isolate ? {
    XDG_DATA_HOME: join(root, "data"), XDG_STATE_HOME: join(root, "state"), XDG_CACHE_HOME: join(root, "cache") } : {}), ...extraEnv };
  const child = spawn("opencode", ["serve", "--hostname", "127.0.0.1", "--port", String(port), "--print-logs"], { env, cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  const logs = [];
  child.stdout.on("data", (d) => logs.push(String(d)));
  child.stderr.on("data", (d) => logs.push(String(d)));
  const base = `http://127.0.0.1:${port}`;
  const headers = { authorization: "Basic " + Buffer.from(`opencode:${password}`).toString("base64"), "content-type": "application/json" };
  const api = async (method, path, body, { query } = {}) => {
    const r = await fetch(base + path + (query ? (path.includes("?") ? "&" : "?") + query : ""), { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let json; try { json = text ? JSON.parse(text) : undefined; } catch { json = text; }
    return { status: r.status, body: json };
  };
  for (let i = 0; i < 100; i++) {
    try { const r = await api("GET", "/api/info"); if (r.status === 200) break; } catch {}
    await new Promise((r) => setTimeout(r, 200));
    if (i === 99) { child.kill(); throw new Error("server did not start:\n" + logs.join("")); }
  }
  const stop = () => new Promise((res) => { child.once("exit", res); child.kill("SIGTERM"); setTimeout(() => child.kill("SIGKILL"), 3000); });
  return { base, password, root, headers, api, stop, logs, child };
}

export const loc = (dir) => `location[directory]=${encodeURIComponent(dir)}`;

// Subscribe to /api/event, collecting parsed events until stop() is called.
export function collectEvents(srv, types) {
  const events = []; const ac = new AbortController();
  const q = types ? "?" + types.map((t) => "types=" + encodeURIComponent(t)).join("&") : "";  // repeat the param, one per type
  const done = (async () => {
    const r = await fetch(srv.base + "/api/event" + q, { headers: srv.headers, signal: ac.signal });
    const dec = new TextDecoder(); let buf = "";
    try { for await (const chunk of r.body) { buf += dec.decode(chunk, { stream: true });
      let i; while ((i = buf.indexOf("\n\n")) >= 0) { const raw = buf.slice(0, i); buf = buf.slice(i + 2);
        const data = raw.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
        if (data) { try { events.push(JSON.parse(data)); } catch {} } } } } catch {}
  })();
  return { events, stop: () => { ac.abort(); return done; } };
}
