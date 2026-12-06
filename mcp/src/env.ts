// The environment handed to the private `opencode serve`. The MCP server inherits the host harness's whole
// environment (in Claude Code that includes session and messaging tokens), and opencode passes its own
// environment to the shell tool, so a subagent with a shell could read and send anything we pass. We pass an
// allowlist. Names are compared in upper case: Windows names come in any case (`Path`, `SystemRoot`), and
// proxy variables are often lower case.

/** Names passed when present. */
const NAMES = new Set([
  // basics
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "TMP", "TEMP", "TZ", "TERM", "COLORTERM", "LANG", "LANGUAGE",
  // Windows basics
  "SYSTEMROOT", "COMSPEC", "PATHEXT", "WINDIR", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "PROGRAMFILES",
  "PROGRAMFILES(X86)", "PROGRAMW6432", "COMMONPROGRAMFILES", "COMMONPROGRAMFILES(X86)", "SYSTEMDRIVE", "USERNAME",
  "HOMEDRIVE", "HOMEPATH", "COMPUTERNAME", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS",
  // network
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR",
  "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE", "NODE_USE_ENV_PROXY",
  // the user's opencode config folder (the private server's data, state and cache folders are set by the caller)
  "XDG_CONFIG_HOME",
  // provider settings
  "AWS_SESSION_TOKEN", "AWS_REGION", "AWS_DEFAULT_REGION", "AWS_PROFILE",
  "AZURE_RESOURCE_NAME", "AZURE_COGNITIVE_SERVICES_RESOURCE_NAME",
  "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_CLOUD_PROJECT", "GOOGLE_CLOUD_LOCATION", "VERTEX_LOCATION",
  // provider credentials that fit no pattern below: the `env` names of opencode 2.4.4's built-in providers
  // (models.dev catalog) and the names its binary reads. GITHUB_TOKEN is not here: no provider reads it
  // (Copilot reads COPILOT_GITHUB_TOKEN), and hosts and CI set it for other purposes.
  "AWS_BEARER_TOKEN_BEDROCK", "GOOGLE_VERTEX_PROJECT", "GOOGLE_VERTEX_LOCATION", "COPILOT_GITHUB_TOKEN",
  "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_GATEWAY_ID", "DATABRICKS_HOST", "DATABRICKS_TOKEN", "DIGITALOCEAN_ACCESS_TOKEN",
  "FRIENDLI_TOKEN", "GITLAB_TOKEN", "GITLAB_INSTANCE_URL", "GITLAB_AI_GATEWAY_URL", "HF_TOKEN", "MODAL_PROXY_TOKEN",
  "NEON_AI_GATEWAY_TOKEN", "SNOWFLAKE_ACCOUNT", "SNOWFLAKE_CORTEX_PAT", "SNOWFLAKE_CORTEX_TOKEN", "WATSONX_AI_APIKEY",
  "WATSONX_AI_PROJECT_ID", "AICORE_SERVICE_KEY", "AICORE_DEPLOYMENT_ID", "AICORE_RESOURCE_GROUP", "ABLIT_KEY",
  "INFOMANIAK_PRODUCT_ID", "RUNINFRA_GATEWAY_KEY", "SUBMODEL_INSTAGEN_ACCESS_KEY", "ZENIFRA_AI_KEY",
]);
// No AZURE_ prefix: it would pass AZURE_CLIENT_SECRET and Azure DevOps tokens; opencode 2.4.4 reads only the
// resource names above and *_API_KEY names.
const PREFIXES = ["LC_", "OPENCODE_"];
const SUFFIXES = ["_API_KEY", "_API_TOKEN", "_ACCESS_KEY_ID", "_SECRET_ACCESS_KEY", "_BASE_URL"];
/** Never passed by the rules above, whatever they match; only an exact name in SUBHARNESS_PASS_ENV overrides this. */
const EXCLUDED = ["CLAUDE", "CCR_", "SUBHARNESS_", "MCP_"];

function allowed(upper: string): boolean {
  return NAMES.has(upper) || PREFIXES.some((p) => upper.startsWith(p)) || SUFFIXES.some((s) => upper.endsWith(s));
}

/** The variables of `parent` that opencode may see: the allowlist plus the user's SUBHARNESS_PASS_ENV entries. */
export function opencodeEnv(parent: Record<string, string | undefined>, cfg: { passEnv: string[] }): Record<string, string> {
  const exact = new Set<string>(), globs: string[] = [];
  for (const p of cfg.passEnv) {
    if (p.endsWith("*")) globs.push(p.slice(0, -1).toUpperCase()); else exact.add(p.toUpperCase());
  }
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(parent)) {
    if (value === undefined) continue;
    const upper = name.toUpperCase();
    const excluded = EXCLUDED.some((p) => upper.startsWith(p));
    if (exact.has(upper) || (!excluded && (allowed(upper) || globs.some((g) => upper.startsWith(g))))) out[name] = value;
  }
  return out;
}

/**
 * Names (not values) of variables the filter above drops although some provider expects exactly that name, so
 * `config` can say "set SUBHARNESS_PASS_ENV to pass X". Names with an excluded prefix are never reported: the
 * advice must not point at host or subharness variables. Sorted, original spelling.
 */
export function filteredKeyNames(
  parent: Record<string, string | undefined>, cfg: { passEnv: string[] }, expected: Iterable<string>,
): string[] {
  const want = new Set<string>();
  for (const n of expected) want.add(n.toUpperCase());
  const passed = opencodeEnv(parent, cfg);
  return Object.entries(parent)
    .filter(([name, value]) => {
      const upper = name.toUpperCase();
      return value !== undefined && !(name in passed) && want.has(upper) && !EXCLUDED.some((p) => upper.startsWith(p));
    })
    .map(([name]) => name)
    .sort();
}
