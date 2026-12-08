// HTTP stub of the opencode 2.4.4 server routes subharness uses, with the shapes recorded in
// docs/research/2026-12-03-opencode-spikes.md (maintenance branch). Used in-process (startFake) or as a fake
// `opencode` binary: `node fake-opencode.ts serve --hostname 127.0.0.1 --port <n>`.
import http from "node:http";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface Req { method: string; path: string; query: URLSearchParams; body: any }
export interface FakeModel {
  id: string; providerID: string; name: string; enabled?: boolean;
  cost: { input: number; output: number }[]; variants: { id: string }[];
}
export interface FakeOptions {
  password?: string;
  port?: number;
  host?: string;
  /** GETs of /api/model and /api/agent per location that return an empty catalog first. */
  lazyCalls?: number;
  models?: FakeModel[];
  agents?: { id: string; mode: string; hidden: boolean }[];
  /** Called after POST /api/session/{id}/prompt has answered. */
  onPrompt?: (fake: Fake, sessionID: string, text: string) => void;
  extraRoutes?: (req: Req, res: http.ServerResponse) => boolean;
  /** Bodies of the config-related GET routes (shaped as opencode 2.4.5 answers them); each is served as given. */
  info?: unknown;
  configDirs?: unknown;
  providers?: unknown[];
  /** The first N GETs of /api/provider answer an empty list (the real list keeps filling after the models appear). */
  providerLazyCalls?: number;
  integrations?: unknown[];
  /** Served at /api/credential, which no subharness code may ever request. */
  credentials?: unknown;
  /** JSON file that keeps sessions and messages across restarts (like opencode.db). */
  persistFile?: string;
}
export interface Fake {
  port: number;
  url: string;
  requests: Req[];
  messages: Map<string, any[]>; // newest first, as GET /api/session/{id}/message
  emit(type: string, data: Record<string, unknown>): void;
  persistNow(): void;
  stop(): Promise<void>;
}

export const DEFAULT_MODELS: FakeModel[] = [
  { id: "big-pickle", providerID: "opencode", name: "Big Pickle", cost: [{ input: 0, output: 0 }], variants: [] },
  { id: "paid-1", providerID: "acme", name: "Paid", cost: [{ input: 1.1, output: 3.3 }], variants: [{ id: "high" }] },
  { id: "m1", providerID: "mock", name: "Mock 1", cost: [], variants: [{ id: "fast" }, { id: "deep" }] },
];
export const DEFAULT_AGENTS = [
  { id: "build", mode: "primary", hidden: false },
  { id: "general", mode: "subagent", hidden: false },
  { id: "title", mode: "primary", hidden: true },
];

export function startFake(opts: FakeOptions = {}): Promise<Fake> {
  const requests: Req[] = [];
  const messages = new Map<string, any[]>();
  if (opts.persistFile && existsSync(opts.persistFile)) {
    for (const [k, v] of Object.entries(JSON.parse(readFileSync(opts.persistFile, "utf8")))) messages.set(k, v as any[]);
  }
  const persist = () => { if (opts.persistFile) writeFileSync(opts.persistFile, JSON.stringify(Object.fromEntries(messages))); };
  const seen = new Map<string, number>();
  const dirs = new Map<string, string>(); // session id -> location directory
  const clients = new Set<{ res: http.ServerResponse; types: string[] }>();
  let n = Date.now(); // ids stay unique across restarts
  let providerCalls = 0;
  const auth = opts.password === undefined ? undefined
    : "Basic " + Buffer.from(`opencode:${opts.password}`).toString("base64");

  const fake: Fake = {
    port: 0, url: "", requests, messages, persistNow: () => persist(),
    emit(type, data) {
      const line = `data: ${JSON.stringify({ id: `evt_${++n}`, created: Date.now(), type, data })}\n\n`;
      for (const c of clients) if (c.types.length === 0 || c.types.includes(type)) c.res.write(line);
    },
    stop() {
      for (const c of clients) c.res.end();
      return new Promise((r) => { srv.close(() => r()); srv.closeAllConnections(); });
    },
  };

  const send = (res: http.ServerResponse, status: number, body?: unknown) => {
    if (body === undefined) { res.writeHead(status).end(); return; }
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  };

  const srv = http.createServer((hreq, res) => {
    let raw = "";
    hreq.on("data", (c) => (raw += c));
    hreq.on("end", () => {
      const u = new URL(hreq.url ?? "/", "http://x");
      let body: any;
      try { body = raw ? JSON.parse(raw) : undefined; } catch { body = raw; }
      const req: Req = { method: hreq.method ?? "GET", path: u.pathname, query: u.searchParams, body };
      if (!u.pathname.startsWith("/fake/")) requests.push(req);
      if (opts.extraRoutes?.(req, res)) return; // unauthenticated test hooks
      if (auth && hreq.headers.authorization !== auth) return send(res, 401, { error: "unauthorized" });
      const loc = u.searchParams.get("location[directory]") ?? "";
      const lazy = (kind: string) => {
        const k = `${kind}:${loc}`;
        const c = seen.get(k) ?? 0;
        seen.set(k, c + 1);
        return c < (opts.lazyCalls ?? 1);
      };
      const m = (re: RegExp) => re.exec(u.pathname);
      let g: RegExpExecArray | null;
      if (req.method === "GET" && u.pathname === "/api/info") return send(res, 200, opts.info ?? { data: { version: "2.4.4", pid: process.pid } });
      if (req.method === "GET" && u.pathname === "/api/config") return send(res, 200, opts.configDirs ?? []);
      if (req.method === "GET" && u.pathname === "/api/provider") {
        providerCalls++;
        return send(res, 200, { location: { directory: loc }, data: providerCalls <= (opts.providerLazyCalls ?? 0) ? [] : opts.providers ?? [] });
      }
      if (req.method === "GET" && u.pathname === "/api/integration") return send(res, 200, { location: { directory: loc }, data: opts.integrations ?? [] });
      if (req.method === "GET" && u.pathname === "/api/credential") return send(res, 200, { data: opts.credentials ?? [] });
      if (req.method === "GET" && u.pathname === "/api/model") {
        return send(res, 200, { location: { directory: loc }, data: lazy("model") ? [] : (opts.models ?? DEFAULT_MODELS) });
      }
      if (req.method === "GET" && u.pathname === "/api/agent") {
        const all = opts.agents ?? DEFAULT_AGENTS;
        return send(res, 200, { location: { directory: loc }, data: lazy("agent") ? all.filter((a) => a.id === "build") : all });
      }
      if (req.method === "POST" && u.pathname === "/api/session") {
        const id = `ses_${++n}`;
        messages.set(id, []);
        if (typeof body?.location?.directory === "string") dirs.set(id, body.location.directory);
        persist();
        return send(res, 200, { data: { id, agent: body?.agent ?? "build", location: body?.location, title: body?.title } });
      }
      if (req.method === "POST" && (g = m(/^\/api\/session\/([^/]+)\/prompt$/))) {
        const id = g[1];
        const msg = { id: `msg_${++n}`, sessionID: id, type: "user", payload: { text: body?.text } };
        messages.get(id)?.unshift(msg);
        persist();
        send(res, 200, { data: msg });
        setImmediate(() => opts.onPrompt?.(fake, id, body?.text));
        return;
      }
      if (req.method === "POST" && m(/^\/api\/session\/[^/]+\/(model|agent|interrupt)$/)) return send(res, 204);
      if (req.method === "PATCH" && (g = m(/^\/api\/session\/([^/]+)$/)) && messages.has(g[1])) return send(res, 204);
      if (req.method === "GET" && (g = m(/^\/api\/session\/([^/]+)$/)) && messages.has(g[1])) {
        return send(res, 200, { data: { id: g[1], location: { directory: dirs.get(g[1]) } } });
      }
      if (req.method === "GET" && (g = m(/^\/api\/session\/([^/]+)\/message$/))) {
        return send(res, 200, { data: messages.get(g[1]) ?? [] });
      }
      if (req.method === "GET" && u.pathname === "/api/event") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        res.flushHeaders();
        const c = { res, types: u.searchParams.getAll("types") };
        clients.add(c);
        res.on("close", () => clients.delete(c));
        return;
      }
      send(res, 404, { error: "not found" });
    });
  });
  return new Promise((resolve) => {
    srv.listen(opts.port ?? 0, opts.host ?? "127.0.0.1", () => {
      const a = srv.address();
      fake.port = typeof a === "object" && a ? a.port : 0;
      fake.url = `http://127.0.0.1:${fake.port}`;
      resolve(fake);
    });
  });
}

/** A scripted turn: two steps, a write tool call, then text; ends succeeded. */
export function scriptedTurn(fake: Fake, sessionID: string, path = "/w/new.txt"): void {
  const e = (t: string, d: Record<string, unknown> = {}) => fake.emit(t, { sessionID, ...d });
  e("session.execution.started");
  e("session.step.started", { agent: "build" });
  e("session.tool.input.started", { id: "call_1", name: "write" });
  e("session.tool.called", { id: "call_1", input: { path, content: "x" } });
  e("session.tool.success", { id: "call_1", content: [{ type: "text", text: "ok" }] });
  e("session.tool.input.started", { id: "call_2", name: "read" });
  e("session.tool.called", { id: "call_2", input: { path: "/w/other.txt" } });
  e("session.tool.success", { id: "call_2", content: [] });
  e("session.step.started", { agent: "build" });
  e("session.text.delta", { delta: "final " });
  e("session.text.delta", { delta: "answer" });
  e("session.execution.succeeded");
  fake.messages.get(sessionID)?.unshift(
    { type: "idle", outcome: "succeeded" },
    { type: "assistant", agent: "build", content: [{ type: "text", text: "final answer" }] },
  );
}

// Run as a fake `opencode` binary: only `serve --hostname H --port N` is accepted.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args[0] !== "serve") { console.error(`fake opencode: unsupported command ${args.join(" ")}`); process.exit(2); }
  const arg = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  // A grandchild in the same process group, so tests can check that stop() kills the group.
  const sleeper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const env = {
    pid: process.pid, sleeperPid: sleeper.pid, cwd: process.cwd(), args,
    XDG_DATA_HOME: process.env.XDG_DATA_HOME, XDG_STATE_HOME: process.env.XDG_STATE_HOME,
    XDG_CACHE_HOME: process.env.XDG_CACHE_HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    OPENCODE_CONFIG_CONTENT: process.env.OPENCODE_CONFIG_CONTENT,
    OPENCODE_DISABLE_PROJECT_CONFIG: process.env.OPENCODE_DISABLE_PROJECT_CONFIG,
    OPENCODE_CONFIG_PROJECT_DISABLE: process.env.OPENCODE_CONFIG_PROJECT_DISABLE,
    OPENCODE_CONFIG: process.env.OPENCODE_CONFIG,
    hasPassword: Boolean(process.env.OPENCODE_PASSWORD),
    envKeys: Object.keys(process.env),
  };
  // Like opencode, list the agents injected through OPENCODE_CONFIG_CONTENT.
  let injected: string[] = [];
  try { injected = Object.keys(JSON.parse(process.env.OPENCODE_CONFIG_CONTENT ?? "{}").agents ?? {}); } catch { /* ignore */ }
  let fakeRef: Fake | undefined;
  fakeRef = await startFake({
    password: process.env.OPENCODE_PASSWORD,
    agents: [...DEFAULT_AGENTS, ...injected.map((id) => ({ id, mode: "subagent", hidden: false }))],
    host: arg("--hostname"),
    port: Number(arg("--port")),
    persistFile: process.env.XDG_DATA_HOME ? join(process.env.XDG_DATA_HOME, "fake-sessions.json") : undefined,
    extraRoutes(req, res) {
      if (req.path === "/fake/reply") { // test hook: store an assistant reply for a session
        fakeRef?.messages.get(String(req.query.get("session")))?.unshift({ type: "assistant", content: [{ type: "text", text: req.query.get("text") }] });
        fakeRef?.persistNow();
        res.writeHead(204).end();
        return true;
      }
      if (req.path !== "/fake/env") return false;
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(env));
      return true;
    },
  });
  console.log(`server listening on http://${arg("--hostname")}:${arg("--port")}`);
}
