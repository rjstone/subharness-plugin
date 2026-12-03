// The interface the MCP tools use to run subagents, independent of the engine behind it.

export type BackendEvent =
  | { type: "step" }
  | { type: "edit"; path: string }
  | { type: "compaction" }
  | { type: "text"; delta: string }
  | { type: "idle" }
  | { type: "error"; message: string };

export interface ModelInfo {
  id: string; // "provider/model"
  provider: string;
  name: string;
  free: boolean;
  variants: string[];
}

export interface Backend {
  /** Idempotent. In private mode spawns the server; rejects with BackendUnavailable. */
  start(): Promise<void>;
  /** Kills the private server's process group; resolves once it has exited. */
  stop(): Promise<void>;
  createSession(o: { cwd: string; title: string }): Promise<string>;
  /** Queues a turn. `model` is "provider/model[#variant]"; agent and model are applied to the session first. */
  prompt(id: string, o: { text: string; agent: string; model?: string }): Promise<void>;
  /** Events of one session from the moment of the call until `signal` aborts. */
  events(id: string, signal: AbortSignal): AsyncIterable<BackendEvent>;
  lastReply(id: string): Promise<string>;
  interrupt(id: string): Promise<void>;
  models(): Promise<ModelInfo[]>;
  agents(): Promise<string[]>;
}
