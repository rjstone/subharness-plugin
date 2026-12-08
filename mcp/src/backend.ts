// The interface the MCP tools use to run subagents, independent of the engine behind it.
import type { PluginLoad } from "./sandbox.ts";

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

/** How a provider is connected, with no secret in it: an environment variable's name, or "a saved credential". */
export type Connection = { type: "env"; name: string } | { type: "credential"; method: string };

/** A provider that is in play (enabled or automatic) for a location. `apiKeySet` only says a non-empty `apiKey` reached the provider's settings. */
export interface ProviderInfo { id: string; name: string; integrationId: string; activation: string; apiKeySet: boolean }

/** One entry of opencode's provider catalogue: where it looks for a key and what is connected now. */
export interface IntegrationInfo { id: string; name: string; envNames: string[]; offersKey: boolean; connections: Connection[] }

/** What opencode reports about configuration, reduced field by field so no secret can travel with it. */
export interface ConfigFacts { version?: string; providers: ProviderInfo[]; integrations: IntegrationInfo[]; configDirs: string[]; configFiles: string[] }

/** Extra write paths of the OS sandbox around the shell (the private server only). */
export interface SandboxPaths {
  add(paths: string[]): Promise<void>;
  remove(paths: string[]): Promise<void>;
}

export interface Backend {
  /**
   * The private server's sandbox plugin: whether opencode loaded it for `cwd` (call after a session or `agents()` loaded
   * the location). Absent where subharness adds no sandbox.
   */
  sandboxPlugin?(cwd: string): Promise<PluginLoad>;
  /** The private server's sandbox config; undefined where subharness adds no sandbox (shared and URL servers). */
  sandbox?: SandboxPaths;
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
  /** Providers, the catalogue and the config folders as opencode reports them for `cwd`; never any key or credential. */
  configFacts(cwd?: string): Promise<ConfigFacts>;
  /** Agent ids usable in `cwd` (default: the server process's directory). */
  agents(cwd?: string): Promise<string[]>;
}
