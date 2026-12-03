// A scripted Backend for the tool tests: each prompt finishes after `delayMs` with `steps` step events.
import type { Backend, BackendEvent, ModelInfo } from "../src/backend.ts";

export class FakeBackend implements Backend {
  startError?: Error;
  delayMs = 0;
  steps = 2;
  reply = "the report";
  partial = "partial answer";
  failWith?: string;
  prompts: { id: string; text: string; agent: string; model?: string }[] = [];
  interrupts: string[] = [];
  sessions: { id: string; cwd: string; title: string }[] = [];
  agentList = ["build", "general", "explore", "plan", "subharness-reader", "subharness-editor"];
  modelList: ModelInfo[] = [
    { id: "anthropic/claude-opus-5-5", provider: "anthropic", name: "Claude Opus 5.5", free: false, variants: ["high"] },
    { id: "opencode/kimi-k3-free", provider: "opencode", name: "Kimi K3", free: true, variants: [] },
  ];
  stopped = 0;
  #n = 0;
  #listeners = new Map<string, Set<(ev: BackendEvent) => void>>();
  #timers = new Map<string, NodeJS.Timeout>();
  #replies = new Map<string, string>();

  async start(): Promise<void> {
    if (this.startError) throw this.startError;
  }

  async stop(): Promise<void> {
    this.stopped++;
  }

  async createSession(o: { cwd: string; title: string }): Promise<string> {
    await this.start();
    const id = `ses_fake${++this.#n}`;
    this.sessions.push({ id, ...o });
    return id;
  }

  async prompt(id: string, o: { text: string; agent: string; model?: string }): Promise<void> {
    await this.start();
    this.prompts.push({ id, ...o });
    const t = setTimeout(() => {
      this.#timers.delete(id);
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

  async lastReply(id: string): Promise<string> {
    return this.#replies.get(id) ?? "";
  }

  async interrupt(id: string): Promise<void> {
    this.interrupts.push(id);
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

  async agents(): Promise<string[]> {
    await this.start();
    return this.agentList;
  }

  #emit(id: string, ev: BackendEvent): void {
    for (const fn of this.#listeners.get(id) ?? []) fn(ev);
  }
}
