// The `config` operation: gathers facts (settings, paths, environment names, opencode's providers) and hands them
// to the pure report builder. Strictly read-only; it reads no credential and no value of any variable except the
// non-secret SUBHARNESS_* settings (URLs redacted).
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { authHint } from "./authcmd.ts";
import type { ConfigFacts, ModelInfo } from "./backend.ts";
import type { ToolDeps } from "./ops.ts";
import { errorText } from "./ops.ts";
import { catalogueLines, configFilePath, formatReport, parseDebugPaths, providerStatus, redactUrl } from "./configreport.ts";
import type { ProviderRow } from "./configreport.ts";
import { filteredKeyNames, opencodeEnv } from "./env.ts";
import { privateServerDirs } from "./opencode.ts";
import { findExecutable } from "./process.ts";

export interface ConfigArgs { provider?: string; all?: boolean }

/** `opencode debug paths` run as the private server runs: the `config` folder it reports, or undefined. */
function debugConfigDir(deps: ToolDeps, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const { cfg } = deps;
  if (!findExecutable(cfg.opencodeBin, env)) return Promise.resolve(undefined);
  const childEnv = { ...opencodeEnv(env, cfg), ...privateServerDirs(join(cfg.stateDir, "opencode")) };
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
    .map(([k, v]) => `${k}=${redactUrl(String(v).trim())}`);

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
  const configFile = configDir
    ? configFilePath(configDir, (p) => (facts?.configFiles.includes(p) ?? false) || (priv && existsSync(p)))
    : undefined;

  const layers: string[] = [];
  if (priv) {
    layers.push("inline config: subharness's two agents (subharness-reader, subharness-editor) plus formatter and LSP off, merged over any OPENCODE_CONFIG_CONTENT in the environment");
    layers.push("project config (opencode.json or .opencode/ in a project folder) is ignored on purpose: a project plugin would run code inside this server");
  }
  for (const n of ["OPENCODE_CONFIG", "OPENCODE_CONFIG_DIR"]) if (env[n]) layers.push(`${n} is set (${env[n]}); opencode reads it as another layer`);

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

  return formatReport({
    settings,
    binary: cfg.opencodeBin,
    version: facts?.version,
    mode,
    configDir,
    configDirGuess: guess,
    configFile,
    layers,
    privateDirs: priv ? (({ XDG_DATA_HOME, XDG_STATE_HOME }) => ({ data: XDG_DATA_HOME, state: XDG_STATE_HOME }))(privateServerDirs(join(cfg.stateDir, "opencode"))) : undefined,
    filtered,
    unavailable,
    providers,
    others,
    catalogue,
    authCommand: priv ? authHint({ cfg, argv1: deps.argv1 ?? process.argv[1] ?? "" }) : undefined,
  });
}
