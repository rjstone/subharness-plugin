// Pure text builders for the `config` tool. No I/O except the `existing` check injected into configFilePath, and
// no secret can enter here: the inputs are names, ids, counts and booleans (see ConfigFacts in backend.ts).
import { join } from "node:path";
import type { IntegrationInfo, ProviderInfo } from "./backend.ts";

/** One status per provider; precedence: a connection, then a key in the config, then expected variables, then none. */
export function providerStatus(p: ProviderInfo, i: IntegrationInfo | undefined, envPassed?: (name: string) => boolean | undefined): string {
  const conn = i?.connections ?? [];
  const env = conn.find((c) => c.type === "env");
  if (env) return `connected via env ${env.name}`;
  if (conn.some((c) => c.type === "credential")) return "connected via saved credential";
  if (p.apiKeyEnv) {
    const passed = envPassed?.(p.apiKeyEnv);
    if (passed === true) return `key from env ${p.apiKeyEnv} (named in the config file)`;
    if (passed === false) return `not connected: the config file reads env ${p.apiKeyEnv}, which is not set or not passed on`;
    return `key set in the config file (reads env ${p.apiKeyEnv}; not checked)`;
  }
  if (p.apiKeySet) return "key set in the config file";
  const names = i?.envNames ?? [];
  if (names.length) return `not connected: expects ${names.join(" or ")}`;
  return "no key to check (may still work)";
}

export const CATALOGUE_CAP = 50;

/** Catalogue entries whose id or name contains every word; at most `cap`, then a line saying how many more. */
export function catalogueLines(integrations: IntegrationInfo[], words: string[], cap: number = CATALOGUE_CAP): string[] {
  const w = words.map((x) => x.toLowerCase());
  const hit = integrations.filter((i) => {
    const hay = `${i.id} ${i.name}`.toLowerCase();
    return w.every((x) => hay.includes(x));
  });
  const lines = hit.slice(0, cap).map((i) =>
    `- ${i.id} (${i.name}): env ${i.envNames.length ? i.envNames.join(", ") : "none"}${i.offersKey ? "; key login" : ""}`);
  if (hit.length > cap) lines.push(`... ${hit.length - cap} more; add words to narrow the search`);
  return lines;
}

/** Drops `user:password@` from a URL-looking value (SUBHARNESS_SERVER may carry the server's password). */
export function redactUrl(raw: string): string {
  // Greedy up to the LAST "@" of the authority: a raw "@" inside the password must not leave its tail visible.
  return raw.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#\s]*@/i, "$1");
}

/**
 * The file to edit to add a provider in a config folder: opencode.json, or opencode.jsonc when that is the one
 * that exists. `existing` says whether a path exists (injected, so this stays pure).
 */
export function configFilePath(configDir: string, existing: (p: string) => boolean): { path: string; note?: string } {
  const json = join(configDir, "opencode.json");
  const jsonc = join(configDir, "opencode.jsonc");
  if (existing(json)) return { path: json };
  if (existing(jsonc)) return { path: jsonc, note: "this JSONC file exists; edit it rather than creating opencode.json" };
  return { path: json, note: "does not exist yet; create it" };
}

/** The `config` line of `opencode debug paths` (for example `config       /root/.config/opencode`). */
export function parseDebugPaths(text: string): string | undefined {
  const m = /^\s*config\s+(\S.*?)\s*$/m.exec(text);
  return m ? m[1] : undefined;
}

export interface ProviderRow { id: string; name: string; models: number; status: string }

export interface ReportInput {
  /** `NAME=value` lines, values already redacted. */
  settings: string[];
  binary: string;
  version?: string;
  mode: "private" | "shared" | "url";
  configDir?: string;
  /** True when configDir was computed, not reported by opencode. */
  configDirGuess?: boolean;
  configFile?: { path: string; note?: string };
  /** Other config layers, one line each. */
  layers: string[];
  /** The private server's data and state folders (private mode only). */
  privateDirs?: { data: string; state: string };
  /** Names of variables set here but not passed to opencode, that some provider expects. */
  filtered: string[];
  /** Why opencode's own view is missing (backend unreachable), if it is. */
  unavailable?: string;
  providers: ProviderRow[];
  /** Catalogue entries not in play. */
  others: number;
  catalogue?: { heading: string; lines: string[] };
  /** The terminal commands that add a key and copy saved keys (private mode only). */
  authLogin?: string;
  authImport?: string;
}

const SNIPPET = `{
  "$schema": "https://opencode.ai/config.json",
  "providers": {
    "myprovider": {
      "name": "My Provider",
      "package": "aisdk:@ai-sdk/openai-compatible",
      "env": ["MYPROVIDER_API_KEY"],
      "settings": { "baseURL": "https://api.example.com/v1" },
      "models": { "my-model": { "name": "My Model" } }
    }
  }
}`;

export function formatReport(i: ReportInput): string {
  const out: string[] = [];
  out.push("Settings in effect");
  out.push(...(i.settings.length ? i.settings.map((s) => `- ${s}`) : ["- all defaults (no SUBHARNESS_* variable set)"]));

  out.push("", "Where things are");
  out.push(`- opencode: ${i.binary}${i.version ? ` (version ${i.version})` : ""}; server: ${i.mode === "private" ? "private (subharness starts its own)" : i.mode === "shared" ? "the shared background service" : "a URL you set"}`);
  if (i.configFile) out.push(`- file to edit to add or change a provider: ${i.configFile.path}${i.configFile.note ? ` (${i.configFile.note})` : ""}`);
  if (i.configDir) out.push(`- global config folder: ${i.configDir}${i.configDirGuess ? " (a guess: opencode did not report it)" : ""}`);
  else out.push(`- global config folder: unknown${i.mode === "private" ? "" : " (that server's paths are not known from here)"}`);
  out.push(...i.layers.map((l) => `- ${l}`));
  if (i.privateDirs) out.push(`- private server data: ${i.privateDirs.data} (keys saved with the auth command live here); state: ${i.privateDirs.state}`);

  if (i.filtered.length) {
    out.push("", "Environment");
    out.push(`- set here but not passed to opencode, although a provider expects it: ${i.filtered.join(", ")}. To pass one on, add its name to SUBHARNESS_PASS_ENV (names only, comma separated).`);
  }

  out.push("", "Providers in play");
  if (i.unavailable) out.push(`- opencode's own view is not available: ${i.unavailable}`);
  else {
    out.push(...(i.providers.length ? i.providers.map((p) => `- ${p.id}${p.name && p.name !== p.id ? ` (${p.name})` : ""}: ${p.models} model${p.models === 1 ? "" : "s"}; ${p.status}`) : ["- none"]));
    if (i.others > 0) out.push(`${i.others} other known providers; ask with the provider argument (for example provider: "groq").`);
  }
  if (i.catalogue) {
    out.push("", i.catalogue.heading, ...i.catalogue.lines);
  }

  out.push("", "How to add a provider or a key");
  out.push("- A provider opencode already knows: set its environment variable (the name is in the lines above or in a provider search) in the environment of the program that runs this MCP server, and add the name to SUBHARNESS_PASS_ENV if it is listed as not passed.");
  out.push(`- A custom OpenAI-compatible provider: add this to ${i.configFile?.path ?? "the config file above"} (merge it into an existing file). It is picked up at once; no restart:`);
  out.push(...SNIPPET.split("\n").map((l) => `    ${l}`));
  if (i.authLogin && i.authImport) {
    out.push(`- A real key: do not put it in the config file or in chat. Run this in a terminal (opencode asks for the key there; add a provider id such as myprovider after "login" to skip the menu): ${i.authLogin}`);
    out.push(`- To copy a key you already saved with opencode instead: ${i.authImport}`);
  } else {
    out.push("- A real key: not through this server. Add it to the opencode server you use (opencode auth login, run against that server) or set the provider's environment variable there.");
  }
  out.push('- Only where a proxy injects the credential, or the provider needs no key, a placeholder is enough: "settings": { "baseURL": "...", "apiKey": "placeholder" }.');
  return out.join("\n");
}
