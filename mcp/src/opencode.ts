// Backend on opencode v2 (2.4.4) over its HTTP API, plain fetch. Routes, fields and events are the
// ones recorded in docs/research/2026-12-03-opencode-spikes.md (maintenance branch).
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import type { Config } from "./config.ts";
import { opencodeEnv } from "./env.ts";
import { processAlive } from "./registry.ts";
import { SandboxFile, pluginLoadState, sandboxFilePath, sandboxPluginInstalled, sweepSandboxFiles } from "./sandbox.ts";
import type { PluginLoad } from "./sandbox.ts";
import { configFilePath } from "./configreport.ts";
import type { Backend, BackendEvent, Connection, ConfigFacts, IntegrationInfo, ModelInfo, PermissionRule, ProviderInfo } from "./backend.ts";
import { exited, findExecutable, hasExited, killGroup, killGroupNow, spawnGroup } from "./process.ts";
import type { SpawnFn } from "./process.ts";

export type { Backend, BackendEvent, ModelInfo } from "./backend.ts";

/** opencode can't be reached or started. The message names what to fix. */
export class BackendUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackendUnavailable";
  }
}

export interface ModelRef { providerID: string; id: string; variant?: string }

/** "provider/model[#variant]" -> {providerID, id, variant?}; the model id may itself contain "/". */
export function parseModel(s: string): ModelRef {
  const hash = s.indexOf("#");
  const base = hash >= 0 ? s.slice(0, hash) : s;
  const variant = hash >= 0 ? s.slice(hash + 1) : undefined;
  const slash = base.indexOf("/");
  if (slash <= 0 || slash === base.length - 1) throw new Error(`model "${s}" must be "provider/model" or "provider/model#variant"`);
  const ref: ModelRef = { providerID: base.slice(0, slash), id: base.slice(slash + 1) };
  if (variant) ref.variant = variant;
  return ref;
}

/** The event types the client subscribes to; mapEvent only ever sees these. */
export const EVENT_TYPES = [
  "session.inbox.delivered", // also a turn start: a prompt delivered into a still-running execution has no execution.started
  "session.execution.started", // the run's own turn start (turn_started); without it a run ignores every event
  "session.step.started",
  "session.tool.input.started",
  "session.tool.called",
  "session.tool.success",
  "session.compaction.started",
  "session.text.delta",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
];
const EDIT_TOOLS = new Set(["edit", "write"]);
const READY_TIMEOUT_MS = 30_000;
const CATALOG_TIMEOUT_MS = 10_000;
const MODEL_GRACE_MS = 3_000; // providers appear 0.3 to 3 s after a location first loads (spike)
const POLL_MS = 200;
const STDERR_TAIL = 4000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface RawModel { id: string; providerID: string; name?: string; enabled?: boolean; cost?: { input: number; output: number }[]; variants?: { id: string }[] }
interface RawAgent { id: string; mode?: string; hidden?: boolean }
interface SessionState { cwd?: string; agent?: string; model?: string }

function errorText(e: unknown): string {
  if (e === undefined || e === null) return "unknown error";
  if (typeof e === "string") return e;
  if (typeof e === "object") {
    const o = e as { type?: string; message?: string; status?: number };
    const head = [o.type, o.status !== undefined ? `(${o.status})` : undefined].filter(Boolean).join(" ");
    if (o.message) return head ? `${head}: ${o.message}` : o.message;
    if (head) return head;
  }
  return JSON.stringify(e);
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.unref();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const a = s.address();
      const port = typeof a === "object" && a ? a.port : 0;
      s.close(() => resolve(port));
    });
  });
}

/** opencode's shared-service registration file (as @opencode/client's Service.discover reads it). */
export function sharedServiceFile(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "opencode", "service.json");
}

/**
 * Top-level settings for the private server: no formatters (prettier and others run project config code after
 * each edit) and no LSP servers (they run project tooling). opencode 2.4.4 accepts `false` for both keys.
 */
export const PRIVATE_SETTINGS: Readonly<Record<string, unknown>> = Object.freeze({ formatter: false, lsp: false });

/** Plugins the private server always loads: opencode-sandbox wraps the shell tool in an OS sandbox. */
export const PRIVATE_PLUGINS: readonly string[] = Object.freeze(["opencode-sandbox"]);

/**
 * Any OPENCODE_CONFIG_CONTENT already set, with `settings` laid over its top-level keys and our agents merged
 * into its agents (ours win for our ids).
 */
export function mergeConfigContent(
  existing: string | undefined, agents: Record<string, unknown>, settings: Readonly<Record<string, unknown>> = {}, plugins: string[] = [],
): string | undefined {
  if (Object.keys(agents).length === 0 && Object.keys(settings).length === 0 && plugins.length === 0) return existing;
  let base: Record<string, unknown> = {};
  if (existing) {
    try {
      const p = JSON.parse(existing);
      if (p && typeof p === "object" && !Array.isArray(p)) base = p;
    } catch { /* not JSON: opencode could not use it either; replaced by ours */ }
  }
  const theirs = base.agents && typeof base.agents === "object" ? (base.agents as Record<string, unknown>) : {};
  const extra: Record<string, unknown> = {};
  if (plugins.length) {
    const own = Array.isArray(base.plugins) ? base.plugins : [];
    extra.plugins = [...own, ...plugins.filter((p) => !own.includes(p))];
  }
  return JSON.stringify({ ...base, ...settings, ...extra, agents: { ...theirs, ...agents } });
}

/**
 * Environment that places the private server: its XDG folders (its own credential store among them) and
 * OPENCODE_CONFIG, subharness's own opencode.json(c), which opencode lays over the user's global config
 * (OPENCODE_CONFIG_DIR would replace it instead; checked with 2.4.5).
 */
export function privateServerEnv(cfg: Config): Record<string, string> {
  return { ...cfg.dirs.server, OPENCODE_CONFIG: configFilePath(cfg.dirs.config, existsSync).path };
}

export class OpencodeBackend implements Backend {
  /** Locations whose provider lists have settled (see configFacts); `settleMs` is the gap between reads. */
  private settled = new Set<string>();
  /** The private server's sandbox config file (OPENCODE_SANDBOX_CONFIG_PATH); undefined for shared and URL servers. */
  sandbox?: SandboxFile;
  settleMs = 500;
  private cfg: Config;
  private extraAgents: Record<string, unknown>;
  private spawnImpl?: SpawnFn;
  private url?: string;
  private auth?: string;
  private child?: ChildProcess;
  private onExit?: () => void;
  private starting?: Promise<void>;
  private locations = new Map<string, Promise<void>>();
  private sessions = new Map<string, SessionState>();
  private connecting = new Map<string, Set<Promise<unknown>>>();

  constructor(cfg: Config, extraAgents: Record<string, unknown>, spawnImpl?: SpawnFn) {
    this.cfg = cfg;
    this.extraAgents = extraAgents;
    this.spawnImpl = spawnImpl;
    // Stable across restarts, so a new server sees earlier sessions (resume); two servers may share it.
  }

  get baseUrl(): string | undefined { return this.url; }

  start(): Promise<void> {
    if (!this.starting) {
      this.starting = this.doStart().catch((e) => {
        this.starting = undefined; // a later call tries again
        throw e;
      });
    }
    return this.starting;
  }

  async stop(): Promise<void> {
    const pending = this.starting;
    if (pending) await pending.catch(() => {});
    await this.teardown();
    await this.sandbox?.dispose().catch(() => {});
  }

  /** Forgets the endpoint and kills our server, if any. Does not wait for a pending start. */
  private async teardown(): Promise<void> {
    const child = this.child;
    this.child = undefined;
    this.starting = undefined;
    this.url = undefined;
    this.auth = undefined;
    this.locations.clear();
    if (this.onExit) { process.off("exit", this.onExit); this.onExit = undefined; }
    if (child) await killGroup(child);
  }

  private async doStart(): Promise<void> {
    const mode = this.cfg.server;
    if (mode.kind === "url") {
      const u = new URL(mode.url);
      const user = decodeURIComponent(u.username), pass = decodeURIComponent(u.password);
      u.username = ""; u.password = "";
      this.setEndpoint(u.toString().replace(/\/+$/, ""), pass ? (user || "opencode") : undefined, pass || undefined);
      await this.probe(`the opencode server at ${this.url} (SUBHARNESS_SERVER) is not reachable`);
      return;
    }
    if (mode.kind === "shared") {
      const file = sharedServiceFile();
      let info: { url?: string; password?: string };
      try { info = JSON.parse(readFileSync(file, "utf8")); } catch {
        throw new BackendUnavailable(`no shared opencode service is registered (${file} is missing or unreadable): start it with "opencode service start", or set SUBHARNESS_SERVER=private`);
      }
      if (!info.url) throw new BackendUnavailable(`${file} names no service URL`);
      this.setEndpoint(info.url.replace(/\/+$/, ""), info.password ? "opencode" : undefined, info.password);
      await this.probe(`the shared opencode service at ${this.url} (from ${file}) is not reachable: start it with "opencode service start", or set SUBHARNESS_SERVER=private`);
      return;
    }
    await this.startPrivate();
  }

  private setEndpoint(url: string, user?: string, password?: string): void {
    this.url = url;
    this.auth = password === undefined ? undefined : "Basic " + Buffer.from(`${user ?? "opencode"}:${password}`).toString("base64");
  }

  private async probe(message: string): Promise<void> {
    try {
      const r = await fetch(this.url + "/api/info", { headers: this.headers(), signal: AbortSignal.timeout(5000) });
      if (r.status === 401) throw new BackendUnavailable(`${message}: HTTP 401 (wrong or missing password)`);
      if (!r.ok) throw new BackendUnavailable(`${message}: HTTP ${r.status}`);
    } catch (e) {
      this.url = undefined;
      if (e instanceof BackendUnavailable) throw e;
      throw new BackendUnavailable(`${message}: ${(e as Error).message}`);
    }
  }

  private async startPrivate(): Promise<void> {
    const bin = this.cfg.opencodeBin;
    const hint = `set SUBHARNESS_OPENCODE_BIN to the path of the opencode binary (now "${bin}")`;
    if (!this.spawnImpl && !findExecutable(bin)) throw new BackendUnavailable(`opencode was not found: ${hint}`);
    const root = this.cfg.dirs.state;
    for (const d of [...Object.values(this.cfg.dirs.server), this.cfg.dirs.config]) await mkdir(d, { recursive: true });
    const password = randomBytes(24).toString("hex");
    const port = await freePort();
    // OPENCODE_DISABLE_PROJECT_CONFIG: opencode would otherwise load a worktree's `.opencode/` plugins and
    // opencode.json into this server, so a file an agent wrote there could run code on the host (live-checked
    // with 2.4.4: plugins present at load and plugins added mid-run both stop loading; our agents still load).
    // opencode reads OPENCODE_CONFIG_PROJECT_DISABLE first, so a user's value of it must not override ours.
    // Only an allowlist of our own environment is passed (env.ts): opencode hands it to the shell tool.
    // The sandbox plugin reads its config only from our per-process file. The OPENCODE_ allowlist prefix would
    // pass a parent's OPENCODE_DISABLE_SANDBOX (skips sandboxing) and OPENCODE_SANDBOX_* (inline config wins
    // over the path), so those are removed below.
    sweepSandboxFiles(this.cfg, processAlive);
    this.sandbox ??= new SandboxFile(this.cfg);
    try {
      await this.sandbox.add([]); // a valid file before the plugin first reads it
    } catch (e) {
      throw new BackendUnavailable(`the sandbox config could not be written: ${(e as Error).message}`);
    }
    const inherited = opencodeEnv(process.env, this.cfg);
    for (const k of Object.keys(inherited)) {
      const u = k.toUpperCase();
      if (u === "OPENCODE_DISABLE_SANDBOX" || u.startsWith("OPENCODE_SANDBOX")) delete inherited[k];
    }
    const env: NodeJS.ProcessEnv = {
      ...inherited, ...privateServerEnv(this.cfg), OPENCODE_PASSWORD: password, OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_CONFIG_PROJECT_DISABLE: "1",
      OPENCODE_SANDBOX_CONFIG_PATH: sandboxFilePath(this.cfg),
    };
    const content = mergeConfigContent(process.env.OPENCODE_CONFIG_CONTENT, this.extraAgents, PRIVATE_SETTINGS, [...PRIVATE_PLUGINS]);
    if (content !== undefined) env.OPENCODE_CONFIG_CONTENT = content;

    let child: ChildProcess;
    try {
      child = spawnGroup(bin, ["serve", "--hostname", "127.0.0.1", "--port", String(port)], {
        env, cwd: root, lowPriority: this.cfg.lowPriority, spawnImpl: this.spawnImpl,
      });
    } catch (e) {
      throw new BackendUnavailable(`opencode could not be started (${(e as Error).message}): ${hint}`);
    }
    let tail = "";
    const keep = (d: Buffer) => { tail = (tail + String(d)).slice(-STDERR_TAIL); };
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    let spawnError: Error | undefined;
    child.on("error", (e) => { spawnError = e; });
    this.child = child;
    this.onExit = () => killGroupNow(child);
    process.on("exit", this.onExit);
    // If the server dies later, forget it so the next call respawns it (same state dir).
    child.once("exit", () => {
      if (this.child !== child) return; // stopped or replaced on purpose
      this.child = undefined;
      this.starting = undefined;
      this.url = undefined;
      this.auth = undefined;
      this.locations.clear();
      if (this.onExit) { process.off("exit", this.onExit); this.onExit = undefined; }
      killGroupNow(child); // anything it left in its group
    });
    this.setEndpoint(`http://127.0.0.1:${port}`, "opencode", password);

    const fail = async (why: string) => {
      const out = tail.split(password).join("<password>").trim();
      await this.teardown();
      return new BackendUnavailable(`opencode failed to start (${why})${out ? `: ${out}` : ""}. If it is not opencode v2, ${hint}`);
    };
    const deadline = Date.now() + READY_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (spawnError) throw await fail(spawnError.message);
      if (hasExited(child)) throw await fail(`exited with ${child.exitCode ?? child.signalCode}`);
      try {
        const r = await fetch(this.url + "/api/info", { headers: this.headers(), signal: AbortSignal.timeout(2000) });
        if (r.ok) return;
      } catch { /* not listening yet */ }
      await Promise.race([sleep(POLL_MS), exited(child)]);
    }
    throw await fail(`no answer on ${this.url} within ${READY_TIMEOUT_MS / 1000} s`);
  }

  private headers(json = false): Record<string, string> {
    const h: Record<string, string> = {};
    if (this.auth) h.authorization = this.auth;
    if (json) h["content-type"] = "application/json";
    return h;
  }

  private async api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    await this.start();
    // Every call here is answered at once by opencode (a prompt returns once queued); the event stream, which
    // stays open for a whole run, does not come through here.
    const ms = this.cfg.httpTimeoutMs;
    const timedOut = () => new BackendUnavailable(
      `opencode at ${this.url} did not answer ${method} ${path} within ${ms / 1000} s (SUBHARNESS_HTTP_TIMEOUT_MS); it may be overloaded or hung`,
    );
    const signal = AbortSignal.timeout(ms);
    let r: Response;
    let text: string;
    try {
      r = await fetch(this.url + path, {
        method, headers: this.headers(body !== undefined), body: body === undefined ? undefined : JSON.stringify(body), signal,
      });
    } catch (e) {
      if (signal.aborted) throw timedOut();
      throw new BackendUnavailable(`opencode at ${this.url} did not answer ${method} ${path}: ${(e as Error).message}`);
    }
    try {
      text = await r.text();
    } catch (e) {
      if (signal.aborted) throw timedOut();
      throw new BackendUnavailable(`opencode at ${this.url} broke off its answer to ${method} ${path}: ${(e as Error).message}`);
    }
    if (!r.ok) throw new Error(`opencode ${method} ${path} -> HTTP ${r.status}: ${text.slice(0, 300)}`);
    return (text ? JSON.parse(text) : undefined) as T;
  }

  private loc(dir: string): string { return `location[directory]=${encodeURIComponent(dir)}`; }

  private async rawModels(dir: string): Promise<RawModel[]> {
    return (await this.api<{ data: RawModel[] }>("GET", `/api/model?${this.loc(dir)}`)).data ?? [];
  }

  private async rawAgents(dir: string): Promise<RawAgent[]> {
    return (await this.api<{ data: RawAgent[] }>("GET", `/api/agent?${this.loc(dir)}`)).data ?? [];
  }

  /** A location's catalog loads lazily: poll until models and our agents are listed (bounded). */
  private ensureLocation(dir: string): Promise<void> {
    let p = this.locations.get(dir);
    if (!p) {
      const want = Object.keys(this.extraAgents);
      p = (async () => {
        const deadline = Date.now() + CATALOG_TIMEOUT_MS;
        for (;;) {
          const [models, agents] = await Promise.all([this.rawModels(dir), this.rawAgents(dir)]);
          const ids = new Set(agents.map((a) => a.id));
          if (models.length > 0 && want.every((a) => ids.has(a))) return;
          if (Date.now() >= deadline) return; // proceed; validation reports what is missing
          await sleep(POLL_MS);
        }
      })();
      p.catch(() => this.locations.delete(dir));
      this.locations.set(dir, p);
    }
    return p;
  }

  async createSession(o: { cwd: string; title: string; permissions?: PermissionRule[] }): Promise<string> {
    await this.ensureLocation(o.cwd);
    const r = await this.api<{ data: { id: string; agent?: string } }>("POST", "/api/session", {
      title: o.title, location: { directory: o.cwd }, ...(o.permissions?.length ? { permissions: o.permissions } : {}),
    });
    this.sessions.set(r.data.id, { cwd: o.cwd });
    return r.data.id;
  }

  async prompt(id: string, o: { text: string; agent: string; model?: string }): Promise<void> {
    const s = this.sessions.get(id) ?? {};
    const model = o.model ?? this.cfg.defaultModel;
    const ref = model === undefined ? undefined : parseModel(model);
    if (s.cwd !== undefined) await this.validate(s.cwd, o.agent, model, ref);
    if (s.agent !== o.agent) await this.api("POST", `/api/session/${id}/agent`, { agent: o.agent });
    s.agent = o.agent;
    if (ref && s.model !== model) await this.api("POST", `/api/session/${id}/model`, { model: ref });
    if (model !== undefined) s.model = model;
    this.sessions.set(id, s);
    // Event streams opened for this session must be connected before the turn starts.
    const pending = this.connecting.get(id);
    if (pending) await Promise.allSettled([...pending]);
    await this.api("POST", `/api/session/${id}/prompt`, { text: o.text });
  }

  private async validate(dir: string, agent: string, model: string | undefined, ref: ModelRef | undefined): Promise<void> {
    await this.ensureLocation(dir);
    const agents = await this.agentIds(dir);
    if (!agents.includes(agent)) throw new Error(`unknown agent "${agent}"; available: ${agents.join(", ")}`);
    if (!ref) return;
    // The catalog loads lazily and may list some providers before others: give a missing model a moment.
    const find = async () => (await this.rawModels(dir)).find((x) => x.providerID === ref.providerID && x.id === ref.id);
    let m = await find();
    for (const deadline = Date.now() + MODEL_GRACE_MS; !m && Date.now() < deadline;) {
      await sleep(POLL_MS);
      m = await find();
    }
    if (!m) throw new Error(`unknown model "${ref.providerID}/${ref.id}"; list the models opencode can use with the models tool`);
    const variants = (m.variants ?? []).map((v) => v.id);
    if (ref.variant && !variants.includes(ref.variant)) {
      throw new Error(`model "${model}": unknown variant "${ref.variant}"; variants: ${variants.join(", ") || "none"}`);
    }
  }

  events(id: string, signal: AbortSignal): AsyncIterable<BackendEvent> {
    const ac = new AbortController();
    const onAbort = () => ac.abort();
    if (signal.aborted) ac.abort(); else signal.addEventListener("abort", onAbort, { once: true });
    const query = EVENT_TYPES.map((t) => `types=${encodeURIComponent(t)}`).join("&");
    const conn = this.start().then(() => fetch(`${this.url}/api/event?${query}`, { headers: this.headers(), signal: ac.signal }));
    let set = this.connecting.get(id);
    if (!set) this.connecting.set(id, (set = new Set()));
    set.add(conn);
    const done = () => { set!.delete(conn); if (set!.size === 0) this.connecting.delete(id); };
    conn.then(done, done);
    const self = this;
    return (async function* () {
      try {
        let res: Response;
        try { res = await conn; } catch (e) {
          if (ac.signal.aborted) return;
          throw e instanceof BackendUnavailable ? e : new BackendUnavailable(`opencode event stream at ${self.url}: ${(e as Error).message}`);
        }
        if (!res.ok || !res.body) throw new Error(`opencode GET /api/event -> HTTP ${res.status}`);
        const tools = new Map<string, { name: string; path?: string }>();
        const dec = new TextDecoder();
        let buf = "";
        const reader = res.body.getReader();
        for (;;) {
          let chunk: ReadableStreamReadResult<Uint8Array>;
          try { chunk = await reader.read(); } catch (e) {
            if (ac.signal.aborted) return;
            throw e;
          }
          if (chunk.done) {
            if (ac.signal.aborted) return;
            yield { type: "error", message: "the opencode event stream closed" };
            return;
          }
          buf += dec.decode(chunk.value, { stream: true }).replace(/\r\n/g, "\n");
          let i: number;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const raw = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const data = raw.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
            if (!data) continue;
            let ev: { type?: string; data?: Record<string, any> };
            try { ev = JSON.parse(data); } catch { continue; }
            const d = ev.data ?? {};
            if (d.sessionID !== id) continue;
            for (const out of mapEvent(ev.type ?? "", d, tools)) yield out;
          }
        }
      } finally {
        signal.removeEventListener("abort", onAbort);
        ac.abort();
      }
    })();
  }

  async lastReply(id: string): Promise<string> {
    const r = await this.api<{ data: { type: string; content?: { type: string; text?: string }[] }[] }>("GET", `/api/session/${id}/message`);
    for (const m of r.data ?? []) { // newest first
      if (m.type !== "assistant") continue;
      const text = (m.content ?? []).filter((c) => c.type === "text" && c.text).map((c) => c.text).join("");
      if (text) return text;
    }
    return "";
  }

  /** PATCH /api/session/{id} replaces the session's rules (live-checked with opencode 2.4.4, 2026-12-04). */
  async setSessionPermissions(id: string, permissions: PermissionRule[]): Promise<void> {
    await this.api("PATCH", `/api/session/${id}`, { permissions });
  }

  async sessionDirectory(id: string): Promise<string> {
    const r = await this.api<{ data: { location?: { directory?: string } } }>("GET", `/api/session/${id}`);
    const dir = r?.data?.location?.directory;
    if (typeof dir !== "string") throw new Error(`opencode GET /api/session/${id} names no directory`);
    return dir;
  }

  async interrupt(id: string): Promise<void> {
    await this.api("POST", `/api/session/${id}/interrupt`);
  }

  /** Models opencode lists for `cwd` (default: this process's directory). */
  async models(cwd: string = process.cwd()): Promise<ModelInfo[]> {
    await this.ensureLocation(cwd);
    return (await this.rawModels(cwd)).filter((m) => m.enabled !== false).map((m) => ({
      id: `${m.providerID}/${m.id}`,
      provider: m.providerID,
      name: m.name ?? m.id,
      free: (m.cost ?? []).length > 0 && (m.cost ?? []).every((c) => c.input === 0 && c.output === 0),
      variants: (m.variants ?? []).map((v) => v.id),
    }));
  }

  /**
   * Providers in play, the catalogue and the config folders, mapped field by field. This is the only place the
   * provider and integration responses are read: `/api/provider` entries carry `settings`, which can hold a real
   * `apiKey` (only whether one is set is kept), and `/api/credential` is never requested.
   */
  /** Whether the sandbox plugin loaded for `cwd`; a server that can't answer leaves it pending (nothing known to be wrong). */
  async sandboxPlugin(cwd: string): Promise<PluginLoad> {
    await this.ensureLocation(cwd);
    let entries: unknown[] = [];
    try {
      entries = (await this.api<{ data?: unknown[] }>("GET", `/api/plugin?${this.loc(cwd)}`)).data ?? [];
    } catch (e) {
      if (e instanceof BackendUnavailable) throw e;
      // an opencode without this endpoint: fall back to the install cache alone
    }
    return pluginLoadState(entries, sandboxPluginInstalled(this.cfg.dirs.server.XDG_CACHE_HOME));
  }

  async configFacts(cwd: string = process.cwd()): Promise<ConfigFacts> {
    await this.ensureLocation(cwd);
    const read = async () => {
      try {
        return await Promise.all([
          this.api<any>("GET", `/api/provider?${this.loc(cwd)}`),
          this.api<any>("GET", `/api/integration?${this.loc(cwd)}`),
        ]);
      } catch (e) {
        if (e instanceof BackendUnavailable) throw e;
        // An error body or a broken answer can quote what opencode sent (a provider entry can hold a key): say only that it failed.
        throw new Error("opencode's provider and catalogue endpoints returned an error or an unreadable answer");
      }
    };
    let [prov, integ] = await read();
    if (!this.settled.has(cwd)) {
      // The provider and integration lists keep filling for a few seconds after the model list is non-empty (observed
      // with 2.4.5: 5 of 11 providers, 330 of 336 integrations at the first poll). Wait, once per location, until both
      // counts stay the same across three reads.
      const count = (p: any, i: any) => `${p?.data?.length}/${i?.data?.length}`;
      const deadline = Date.now() + CATALOG_TIMEOUT_MS;
      let same = 1;
      while (same < 3 && Date.now() < deadline) {
        await sleep(this.settleMs);
        const [p2, i2] = await read();
        same = count(p2, i2) === count(prov, integ) ? same + 1 : 1;
        prov = p2;
        integ = i2;
      }
      this.settled.add(cwd);
    }
    const [info, config] = await Promise.all([
      this.api<any>("GET", "/api/info").catch(() => undefined),
      this.api<any>("GET", "/api/config").catch(() => undefined),
    ]);
    const version = info?.data?.version ?? info?.version;
    // `/api/config` is a list of sources: folders, and parsed documents whose `info` is the whole config (it can hold
    // a literal key), so only each entry's type and path are read.
    const sources: any[] = Array.isArray(config) ? config : [];
    const pathsOf = (type: string) => sources.filter((c) => c?.type === type && typeof c.path === "string").map((c) => String(c.path));
    const configDirs = pathsOf("directory");
    const configFiles = pathsOf("document");
    const providers: ProviderInfo[] = (Array.isArray(prov?.data) ? prov.data : []).map((p: any) => ({
      id: String(p.id),
      name: String(p.name ?? p.id),
      integrationId: String(p.integrationID || p.id),
      activation: String(p.activation ?? ""),
      apiKeySet: typeof p.settings?.apiKey === "string" && p.settings.apiKey.length > 0,
    }));
    const integrations: IntegrationInfo[] = (Array.isArray(integ?.data) ? integ.data : []).map((i: any) => {
      const methods: any[] = Array.isArray(i.methods) ? i.methods : [];
      const connections: Connection[] = [];
      for (const c of Array.isArray(i.connections) ? i.connections : []) {
        if (c?.type === "env" && typeof c.name === "string") connections.push({ type: "env", name: c.name });
        else if (c?.type === "credential") connections.push({ type: "credential", method: String(c.method ?? "key") });
      }
      return {
        id: String(i.id),
        name: String(i.name ?? i.id),
        envNames: methods.filter((m) => m?.type === "env").flatMap((m) => (Array.isArray(m.names) ? m.names.map(String) : [])),
        offersKey: methods.some((m) => m?.type === "key"),
        connections,
      };
    });
    return { ...(typeof version === "string" ? { version } : {}), providers, integrations, configDirs, configFiles };
  }

  /** Agent ids usable for a session in `cwd` (hidden internal agents left out). */
  async agents(cwd: string = process.cwd()): Promise<string[]> {
    await this.ensureLocation(cwd);
    return this.agentIds(cwd);
  }

  private async agentIds(dir: string): Promise<string[]> {
    return (await this.rawAgents(dir)).filter((a) => !a.hidden).map((a) => a.id);
  }
}

function mapEvent(type: string, d: Record<string, any>, tools: Map<string, { name: string; path?: string }>): BackendEvent[] {
  switch (type) {
    // Observed with opencode 2.4.5 (server paused, interrupt abandoned, then resumed with an immediate new message):
    // the OLD turn's step/tool/failed events and its session.execution.interrupted arrive first, then the new
    // message's session.inbox.enqueued, session.execution.started, session.inbox.delivered, and its own events,
    // ending in session.execution.succeeded. So a run ignores events until its own execution.started.
    // Also observed: a prompt sent while an execution is running gets session.inbox.enqueued (delivery "steer") and
    // NO new execution.started; session.inbox.delivered follows when the current step ends, then its answer, and one
    // execution.succeeded ends the single execution. Hence inbox.delivered is a turn start too. Failures (HTTP 401,
    // 500, refused connection) always come after an execution.started.
    case "session.execution.started":
    case "session.inbox.delivered": return [{ type: "turn_started" }];
    case "session.step.started": return [{ type: "step" }];
    case "session.tool.input.started":
      if (typeof d.id === "string") tools.set(d.id, { name: String(d.name ?? "") });
      return [];
    case "session.tool.called": {
      const t = tools.get(d.id);
      if (t && typeof d.input?.path === "string") t.path = d.input.path;
      return [];
    }
    case "session.tool.success": {
      const t = tools.get(d.id);
      tools.delete(d.id);
      return t && EDIT_TOOLS.has(t.name) && t.path ? [{ type: "edit", path: t.path }] : [];
    }
    case "session.compaction.started": return [{ type: "compaction" }];
    case "session.text.delta": return typeof d.delta === "string" ? [{ type: "text", delta: d.delta }] : [];
    case "session.execution.succeeded":
    case "session.execution.interrupted": return [{ type: "idle" }];
    case "session.execution.failed": return [{ type: "error", message: errorText(d.error) }, { type: "idle" }];
    default: return [];
  }
}
