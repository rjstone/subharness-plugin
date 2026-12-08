// A scripted Backend for the tool tests: each prompt finishes after `delayMs` with `steps` step events.
import type { PluginLoad } from "../src/sandbox.ts";
import type { Backend, BackendEvent, ConfigFacts, ModelInfo, PermissionRule, SandboxPaths } from "../src/backend.ts";

export class FakeBackend implements Backend {
  startError?: Error;
  sandbox?: SandboxPaths;
  /** What the sandbox plugin check reports (default: loaded). */
  pluginLoad: PluginLoad = { state: "loaded" };
  async sandboxPlugin(): Promise<PluginLoad> { return this.pluginLoad; }
  delayMs = 0;
  steps = 2;
  reply = "the report";
  partial = "partial answer";
  failWith?: string;
  /** When set, createSession throws this. */
  createError?: Error;
  /** When set, setSessionPermissions throws this. */
  permissionsError?: Error;
  /** When set, a turn emits a step this often and never finishes on its own (until interrupted). */
  stepEveryMs?: number;
  /** With stepEveryMs: stop emitting after this many steps (the turn then goes silent). */
  stepLimit?: number;
  prompts: { id: string; text: string; agent: string; model?: string }[] = [];
  /** Session rule replacements, in order, with how many prompts had been sent before each. */
  permissionUpdates: { id: string; permissions: PermissionRule[]; promptsBefore: number }[] = [];
  interrupts: string[] = [];
  sessions: { id: string; cwd: string; title: string; permissions?: PermissionRule[] }[] = [];
  agentList = ["build", "general", "explore", "plan", "subharness-reader", "subharness-editor"];
  modelList: ModelInfo[] = [
    { id: "anthropic/claude-opus-5-5", provider: "anthropic", name: "Claude Opus 5.5", free: false, variants: ["high"] },
    { id: "opencode/kimi-k3-free", provider: "opencode", name: "Kimi K3", free: true, variants: [] },
  ];
  facts: ConfigFacts = {
    version: "2.4.5",
    providers: [{ id: "openrouter", name: "OpenRouter", integrationId: "openrouter", activation: "enabled", apiKeySet: false }],
    integrations: [
      { id: "openrouter", name: "OpenRouter", envNames: ["OPENROUTER_API_KEY"], offersKey: true, connections: [{ type: "env", name: "OPENROUTER_API_KEY" }] },
      { id: "groq", name: "Groq", envNames: ["GROQ_API_KEY"], offersKey: true, connections: [] },
    ],
    configDirs: ["/home/u/.config/opencode"],
    configFiles: [],
  };
  /** When true, a prompt first gets a stale `idle` (an earlier turn's late interrupt) before its turn starts. */
  staleIdleOnPrompt = false;
  /** With staleIdleOnPrompt: only for the Nth prompt on (1 = every prompt, 2 = from the first nudge or resume). */
  staleIdleMinPrompt = 1;
  /** When true, interrupt hangs until releaseInterrupts() (an opencode that stopped answering). */
  interruptHangs = false;
  /** When true, lastReply hangs until releaseInterrupts(). */
  lastReplyHangs = false;
  #hung: (() => void)[] = [];
  stopped = 0;
  #n = 0;
  #listeners = new Map<string, Set<(ev: BackendEvent) => void>>();
  #timers = new Map<string, NodeJS.Timeout>();
  #intervals = new Map<string, NodeJS.Timeout>();
  #replies = new Map<string, string>();

  async start(): Promise<void> {
    if (this.startError) throw this.startError;
  }

  async stop(): Promise<void> {
    this.stopped++;
  }

  async createSession(o: { cwd: string; title: string; permissions?: PermissionRule[] }): Promise<string> {
    await this.start();
    if (this.createError) throw this.createError;
    const id = `ses_fake${++this.#n}`;
    this.sessions.push({ id, ...o });
    return id;
  }

  async prompt(id: string, o: { text: string; agent: string; model?: string }): Promise<void> {
    await this.start();
    this.prompts.push({ id, ...o });
    const stale = this.staleIdleOnPrompt && this.prompts.length >= this.staleIdleMinPrompt;
    if (stale) setTimeout(() => this.#emit(id, { type: "idle" }), 5);
    if (this.stepEveryMs !== undefined) {
      let n = 0;
      const begin = () => { this.#emit(id, { type: "turn_started" });
      const iv = setInterval(() => {
        if (this.stepLimit !== undefined && n >= this.stepLimit) return;
        n++;
        this.#emit(id, { type: "step" });
      }, this.stepEveryMs);
      this.#intervals.set(id, iv); };
      if (stale) setTimeout(begin, 15); else begin();
      return;
    }
    const t = setTimeout(() => {
      this.#timers.delete(id);
      this.#emit(id, { type: "turn_started" });
      for (let i = 0; i < this.steps; i++) this.#emit(id, { type: "step" });
      if (this.failWith) this.#emit(id, { type: "error", message: this.failWith });
      this.#replies.set(id, this.reply);
      this.#emit(id, { type: "idle" });
    }, this.delayMs);
    this.#timers.set(id, t);
  }

  events(id: string, signal: AbortSignal): AsyncIterable<BackendEvent> {
    const queue: BackendEvent[] = [];
    let wake: (() => void) | undefined;
    const fn = (ev: BackendEvent) => { queue.push(ev); wake?.(); };
    let set = this.#listeners.get(id);
    if (!set) this.#listeners.set(id, (set = new Set()));
    set.add(fn);
    signal.addEventListener("abort", () => wake?.(), { once: true });
    return (async function* () {
      try {
        for (;;) {
          while (queue.length) yield queue.shift()!;
          if (signal.aborted) return;
          await new Promise<void>((r) => { wake = r; });
          wake = undefined;
        }
      } finally {
        set!.delete(fn);
      }
    })();
  }

  async setSessionPermissions(id: string, permissions: PermissionRule[]): Promise<void> {
    await this.start();
    if (this.permissionsError) throw this.permissionsError;
    this.permissionUpdates.push({ id, permissions, promptsBefore: this.prompts.length });
  }

  async sessionDirectory(id: string): Promise<string> {
    await this.start();
    const s = this.sessions.find((x) => x.id === id);
    if (!s) throw new Error(`opencode GET /api/session/${id} -> HTTP 404`);
    return s.cwd;
  }

  async lastReply(id: string): Promise<string> {
    if (this.lastReplyHangs) await new Promise<void>((r) => this.#hung.push(r));
    return this.#replies.get(id) ?? "";
  }

  /** Lets every hung interrupt finish (and the turn end with the partial reply). */
  releaseInterrupts(): void {
    for (const r of this.#hung.splice(0)) r();
  }

  async interrupt(id: string): Promise<void> {
    this.interrupts.push(id);
    if (this.interruptHangs) await new Promise<void>((r) => this.#hung.push(r));
    const iv = this.#intervals.get(id);
    if (iv) {
      clearInterval(iv);
      this.#intervals.delete(id);
      this.#replies.set(id, this.partial);
      this.#emit(id, { type: "idle" });
    }
    const t = this.#timers.get(id);
    if (t) {
      clearTimeout(t);
      this.#timers.delete(id);
      this.#replies.set(id, this.partial);
      this.#emit(id, { type: "idle" });
    }
  }

  async models(): Promise<ModelInfo[]> {
    await this.start();
    return this.modelList;
  }

  async configFacts(): Promise<ConfigFacts> {
    await this.start();
    return this.facts;
  }

  async agents(): Promise<string[]> {
    await this.start();
    return this.agentList;
  }

  #emit(id: string, ev: BackendEvent): void {
    for (const fn of this.#listeners.get(id) ?? []) fn(ev);
  }
}
