// The `config` operation: gathers facts (settings, paths, environment names, opencode's providers) and hands them
// to the pure report builder. Strictly read-only; it reads no credential and no value of any variable except the
// non-secret SUBHARNESS_* settings (URLs redacted).
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { authHint } from "./authcmd.ts";
import type { ConfigFacts, ModelInfo } from "./backend.ts";
import type { ToolDeps } from "./ops.ts";
import { errorText } from "./ops.ts";
import { catalogueLines, configFilePath, formatReport, parseDebugPaths, providerStatus, redactUrl } from "./configreport.ts";
import type { ProviderRow } from "./configreport.ts";
import { filteredKeyNames, opencodeEnv } from "./env.ts";
import { privateServerEnv } from "./opencode.ts";
import { findExecutable } from "./process.ts";
import { applyPluginState, hostSandboxStatus } from "./sandbox.ts";

/** The settings subharness reads (config.ts, client.ts); any other SUBHARNESS_* variable is listed by name only. */
const KNOWN_SETTINGS = new Set([
  "SUBHARNESS_ALLOW_BROAD_DIR", "SUBHARNESS_CLIENT_TYPE", "SUBHARNESS_EDITOR_SHELL", "SUBHARNESS_FOREGROUND_SECONDS",
  "SUBHARNESS_HTTP_TIMEOUT_MS", "SUBHARNESS_IDLE_TIMEOUT", "SUBHARNESS_LEGACY_DIR", "SUBHARNESS_LOOP_COMPACTIONS", "SUBHARNESS_LOW_PRIORITY",
  "SUBHARNESS_MAX_NUDGES", "SUBHARNESS_MAX_OUTPUT", "SUBHARNESS_MAX_TASKS", "SUBHARNESS_MODEL", "SUBHARNESS_OPENCODE_BIN",
  "SUBHARNESS_PASS_ENV", "SUBHARNESS_PREFERRED_PROVIDERS", "SUBHARNESS_READ_MODEL", "SUBHARNESS_READ_STEPS",
  "SUBHARNESS_SERVER", "SUBHARNESS_SHELL_ALLOW", "SUBHARNESS_SHELL_MODES", "SUBHARNESS_STALL_STEPS", "SUBHARNESS_STATE_DIR", "SUBHARNESS_TIMEOUT",
]);

export interface ConfigArgs { provider?: string; all?: boolean }

/**
 * `opencode debug paths` run as the private server runs: the `config` folder it reports, or undefined. Used only when
 * the server could not say (it may create empty config and cache folders: opencode does that on any start).
 */
function debugConfigDir(deps: ToolDeps, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const { cfg } = deps;
  if (!findExecutable(cfg.opencodeBin, env)) return Promise.resolve(undefined);
  const childEnv = { ...opencodeEnv(env, cfg), ...privateServerEnv(cfg) };
  return new Promise((resolve) => {
    execFile(cfg.opencodeBin, ["debug", "paths"], { env: childEnv, timeout: 10_000, encoding: "utf8" }, (err, stdout) => {
      resolve(err ? undefined : parseDebugPaths(stdout));
    });
  });
}

export async function configReport(deps: ToolDeps, a: ConfigArgs): Promise<string> {
  const { cfg, backend } = deps;
  const env = deps.env ?? process.env;
  const mode = cfg.server.kind;
  const priv = mode === "private";

  const settings = Object.entries(env)
    .filter(([k, v]) => k.startsWith("SUBHARNESS_") && v !== undefined && v.trim() !== "")
    .sort(([x], [y]) => x.localeCompare(y))
    .map(([k, v]) => (KNOWN_SETTINGS.has(k) ? `${k}=${redactUrl(String(v).trim())}` : `${k} (not a subharness setting; value not shown)`));

  let facts: ConfigFacts | undefined;
  let models: ModelInfo[] = [];
  let unavailable: string | undefined;
  try {
    facts = await backend.configFacts();
    models = await backend.models().catch(() => []);
  } catch (e) {
    unavailable = errorText(e);
  }

  let configDir = facts?.configDirs[0];
  let guess = false;
  if (!configDir && priv) {
    configDir = await debugConfigDir(deps, env);
    if (!configDir) {
      configDir = env.XDG_CONFIG_HOME ? join(env.XDG_CONFIG_HOME, "opencode") : join(homedir(), ".config", "opencode");
      guess = true;
    }
  }
  // Private: subharness's own file, laid over the global folder. Otherwise: the server's global file.
  const configFile = priv
    ? configFilePath(cfg.dirs.config, existsSync)
    : configDir
      ? configFilePath(configDir, (p) => facts?.configFiles.includes(p) ?? false)
      : undefined;

  const layers: string[] = [];
  if (priv) {
    layers.push(`subharness's own file (above) is laid over the global config folder; its settings win. Keys and providers set up for your normal opencode are seen too`);
    layers.push("inline config: subharness's two agents (subharness-reader, subharness-editor) plus formatter and LSP off, merged over any OPENCODE_CONFIG_CONTENT in the environment");
    layers.push("project config (opencode.json or .opencode/ in a project folder) is ignored on purpose: a project plugin would run code inside this server");
  }
  // Names only (their values are paths); and only here, since a remote server never sees this environment.
  if (priv && env.OPENCODE_CONFIG) layers.push("OPENCODE_CONFIG is set in the environment; the private server uses subharness's own file in its place");
  if (priv && env.OPENCODE_CONFIG_DIR) layers.push("OPENCODE_CONFIG_DIR is set in the environment; opencode reads that folder instead of the global config folder");

  const byId = new Map((facts?.integrations ?? []).map((i) => [i.id, i]));
  const perProvider = new Map<string, number>();
  for (const m of models) perProvider.set(m.provider, (perProvider.get(m.provider) ?? 0) + 1);
  const providers: ProviderRow[] = (facts?.providers ?? []).map((p) => ({
    id: p.id, name: p.name, models: perProvider.get(p.id) ?? 0, status: providerStatus(p, byId.get(p.integrationId)),
  }));
  const inPlay = new Set((facts?.providers ?? []).map((p) => p.integrationId));
  const others = (facts?.integrations ?? []).filter((i) => !inPlay.has(i.id)).length;

  const filtered = priv && facts ? filteredKeyNames(env, cfg, facts.integrations.flatMap((i) => i.envNames)) : [];

  let catalogue: { heading: string; lines: string[] } | undefined;
  if (facts && (a.provider?.trim() || a.all)) {
    const words = (a.provider ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length) {
      const lines = catalogueLines(facts.integrations, words);
      catalogue = { heading: `Providers matching "${a.provider!.trim()}"`, lines: lines.length ? lines : [`No provider matches "${a.provider!.trim()}".`] };
    } else {
      catalogue = { heading: `All ${facts.integrations.length} known providers`, lines: catalogueLines(facts.integrations, [], Infinity) };
    }
  }

  // The host probe says the sandbox can work; opencode's plugin list says whether the plugin that applies it loaded.
  let sandbox = (deps.sandboxStatus ?? (() => hostSandboxStatus(cfg.server.kind)))();
  if (priv && facts) sandbox = applyPluginState(sandbox, await backend.sandboxPlugin?.(process.cwd()).catch(() => undefined));

  return formatReport({
    shell: {
      modes: cfg.shellModes, allow: cfg.shellAllow, platform: process.platform, legacyEditorShell: cfg.legacyEditorShell,
      sandbox,
    },
    settings,
    binary: cfg.opencodeBin,
    version: facts?.version,
    mode,
    configDir,
    configDirGuess: guess,
    configFile,
    layers,
    privateDirs: priv ? { data: cfg.dirs.server.XDG_DATA_HOME, state: cfg.dirs.server.XDG_STATE_HOME } : undefined,
    legacy: legacyLines(cfg),
    filtered,
    unavailable,
    providers,
    others,
    catalogue,
    authLogin: priv ? authHint({ cfg, argv1: deps.argv1 ?? process.argv[1] ?? "" }) : undefined,
    authImport: priv ? authHint({ cfg, argv1: deps.argv1 ?? process.argv[1] ?? "", sub: "import <name>" }) : undefined,
  });
}

/**
 * What an older install left in the harness's plugin data folder (SUBHARNESS_LEGACY_DIR), which subharness no
 * longer uses: one line per finding, with a command to copy the keys. Checks existence only; never reads them.
 */
function legacyLines(cfg: ToolDeps["cfg"], platform: NodeJS.Platform = process.platform): string[] {
  const old = cfg.legacyDir;
  if (!old || old === cfg.dirs.state) return [];
  const out: string[] = [];
  const from = join(old, "opencode", "data", "opencode", "auth.json");
  if (existsSync(from)) {
    const to = join(cfg.dirs.server.XDG_DATA_HOME, "opencode", "auth.json");
    const dir = dirname(to);
    const q = (v: string) => `'${v.replace(/'/g, "'\\''")}'`;
    // The folder exists only once the private server has started: create it first.
    const cmd = platform === "win32" ? `(if not exist "${dir}" mkdir "${dir}") && copy "${from}" "${to}"` : `mkdir -p ${q(dir)} && cp ${q(from)} ${q(to)}`;
    out.push(`saved keys are still in the old folder ${old}; subharness no longer reads them. To keep them (overwrites any keys saved since): ${cmd}`);
  }
  if (existsSync(join(old, "tasks.json"))) out.push(`an old task list (tasks.json) is in ${old}; its tasks are not shown. Delete it when you no longer need it`);
  return out;
}
