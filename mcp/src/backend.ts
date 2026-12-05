// The interface the MCP tools use to run subagents, independent of the engine behind it.

export type BackendEvent =
  | { type: "turn_started" }
  | { type: "step" }
  | { type: "edit"; path: string }
  | { type: "compaction" }
  | { type: "text"; delta: string }
  | { type: "idle" }
  | { type: "error"; message: string };

/** An opencode permission rule: `action` is a tool name (or `external_directory`), `resource` a glob. */
export interface PermissionRule {
  action: string;
  resource: string;
  effect: "allow" | "deny";
}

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
  /** `permissions` are session rules applied on top of the agent's own (last matching rule wins). */
  createSession(o: { cwd: string; title: string; permissions?: PermissionRule[] }): Promise<string>;
  /** Queues a turn. `model` is "provider/model[#variant]"; agent and model are applied to the session first. */
  prompt(id: string, o: { text: string; agent: string; model?: string }): Promise<void>;
  /** Events of one session from the moment of the call until `signal` aborts. */
  events(id: string, signal: AbortSignal): AsyncIterable<BackendEvent>;
  lastReply(id: string): Promise<string>;
  /** Replaces a session's rules (they stay on top of the agent's own). */
  setSessionPermissions(id: string, permissions: PermissionRule[]): Promise<void>;
  /** The directory a session works in; rejects for a session opencode does not know. */
  sessionDirectory(id: string): Promise<string>;
  interrupt(id: string): Promise<void>;
  /** Models opencode lists for `cwd` (default: the server process's directory). */
  models(cwd?: string): Promise<ModelInfo[]>;
  /** Agent ids usable in `cwd` (default: the server process's directory). */
  agents(cwd?: string): Promise<string[]>;
}
