# subharness: configuration help and key setup (TODO #12, #13, #14)

Design, 2026-12-06. Written with the user in a brainstorming session; "the user" below is the
repo owner. Builds on `docs/superpowers/specs/2026-12-05-npm-package-design.md` (the npm package
this adds a command to). All opencode facts are for opencode 2.4.5 unless said otherwise.

## Intent

A person (or their agent) who installs subharness should be able to get a provider working without
guessing where opencode reads its config, which environment variables subharness passes on, or
where a key can safely live. Today that knowledge is spread over README "Keys and providers",
REFERENCE.md and the source, and `models` can't say why a provider is missing or whether a listed
one will work.

Two parts, one design question (where a provider is defined and where its key lives):

1. **Configuration help (TODO #12):** an MCP tool, `config`, that reports what the running server
   actually sees, and better docs on adding a provider.
2. **Easier key setup (TODO #13):** a `subharness-mcp auth` command, run in a terminal, that puts
   keys into the private server's own credential store, so they never pass through the agent, the
   chat, the MCP config or a shell profile.

Also TODO #14: restore the AGENTS.md note that `server.json`'s `description` is capped at 100
characters by the MCP Registry schema.

## Goals, non-goals, anti-goals

Goals
- An agent can answer "why isn't provider X working?" and "how do I add provider Y?" from one
  tool call, with exact file paths and a ready-to-paste snippet.
- A user can add a key with one terminal command, with no restart of the harness or of subharness.
- Works for people who run subharness only as an MCP server (npm, `npx -y subharness-mcp`) and have
  never used opencode on its own.

Non-goals
- The tool never writes opencode config or credentials. The agent edits the config file with its
  own harness's (permissioned) file tools, or tells the user what to paste.
- No sync with the user's own opencode credentials (a possible later option, see Approaches).
- No new subharness settings file or `.env` file.
- No change to what subagents may do, or to the env filter.

Anti-goals (failure even if it "works")
- Any secret value in a tool result, a log, an error message or the agent's context.
- A way for a subagent to reach credentials it could not reach before.

## Verified facts (sandbox, opencode 2.4.5, throwaway servers with dummy keys)

- The private server reads the user's global config (`$XDG_CONFIG_HOME/opencode/`, else
  `~/.config/opencode/`) plus an in-memory inline config (`OPENCODE_CONFIG_CONTENT`: our two agents,
  formatter and LSP off, merged over any `OPENCODE_CONFIG_CONTENT` in the MCP server's env). Project
  config is disabled. subharness writes no config file. Its own folders are only data, state and
  cache (`<state dir>/opencode/{data,state,cache}`).
- `GET /api/provider` lists only providers in play (configured custom providers, plus built-ins that
  are enabled or detected from env): 4 entries in a test. `GET /api/integration` is the full
  catalogue, 338 entries (about 16 KB, roughly 4,000 tokens as one line each).
- An integration entry shows `methods` (including the env variable names it reads) and
  `connections`: `{type: "env", name}` or `{type: "credential", id, label, method}`. No secret
  values. **`GET /api/credential` returns key values in plain text: never call it.**
- **`GET /api/provider` entries carry a `settings` object that can hold a literal `apiKey`** (a
  user's config file, or a built-in's public placeholder). The tool may read only `id` and
  `activation` from it, plus at most a boolean "an `apiKey` is set"; never the values.
- Custom providers are listed with their models even with no key at all, so `models` can't show
  whether a provider works. A provider whose `settings.apiKey` is a placeholder (or that needs no
  key, or gets its key from a proxy) shows `connections: []` and only a `key` method in
  `GET /api/integration`: "not connected" there is not proof it is broken.
- Credentials are plaintext rows in `opencode.db` (mode 0600), the same file as sessions. No
  environment variable relocates the credentials or the database, so they can't be shared read-only.
- `opencode auth export [names] | opencode auth import`, with the XDG folders of the private server on
  the import side, copied a credential into a data folder whose server was already running, and the
  server showed it at once. `POST /api/integration/{id}/connect/key` is also live.
- opencode does not load a `.env` file from the server's working folder.
- Editing the global config file while the server runs is picked up at once (a new provider showed in
  `GET /api/provider`); `POST /api/location/reload` returns 204.
- A request to `api.reflection.ai` with no auth header succeeded through the sandbox proxy (it adds
  the credential), so a placeholder `apiKey` is enough where a proxy injects keys.

Not verified (the builder checks these, and adjusts the docs to what is true): `auth login`
writing to the private folder (and OAuth providers); the model list after a config edit; a real
call through a custom provider with a placeholder key; `OPENCODE_CONFIG` and `OPENCODE_CONFIG_DIR`
(they pass the env filter by their prefix); `opencode.jsonc`.

## Approaches considered

- **A. `config` tool plus `auth` command plus docs (chosen by the user).** Biggest change, the
  most useful: the tool reports the server's real view (a terminal command can't, because the MCP
  server's environment and, in plugins, `SUBHARNESS_STATE_DIR` differ from the terminal's), and the
  command keeps keys out of every channel an agent can read.
- **B. As A, but a setting such as `SUBHARNESS_AUTH_IMPORT=openrouter,opencode` copies integrations
  from the user's own opencode store each time the private server starts.** Rejected for now: many
  users have no standalone opencode, so there may be nothing to copy; secrets would pass through the
  subharness process; it depends on `auth export`'s JSON format. A later TODO if wanted.
- **C. Docs plus a `SUBHARNESS_ENV_FILE` read at server start, no tool.** Rejected: plaintext keys on
  disk, needs a restart, and a doctor command in a terminal can't see the MCP server's view.
- Ruled out: pointing the private server at the user's real opencode data folder (shares the whole
  database read-write, sessions included).

## Design

### 1. The `config` tool (read-only report)

Registered in every harness shape through a shared helper, like `registerModels` in
`shapes/common.ts`, under the name `config` (a shape's naming conventions may rename it, as for
`models`). Arguments, all optional: `provider` (words, as in `models`' `filter`) and `all`
(boolean). **Strictly read-only: no argument changes anything** (the user, 2026-12-06), so a harness
can approve the tool once and never prompt for it. Core logic goes in `ops.ts` beside `models`;
`models` itself stays as it is (not merged into `config`: it keeps its name, its allowlist entries
and its place in every shape's documentation).

The report, in this order, one short line per fact:

1. **Settings in effect:** the non-secret `SUBHARNESS_*` values that differ from their defaults.
2. **Where things are:**
   - the opencode binary and its version;
   - the **file to edit to add or change a provider**: `<global config folder>/opencode.json` (say
     whether it exists, and mention `opencode.jsonc` if that is what exists). The folder comes from
     opencode, not from our own guess: the running server's `GET /api/config` (the directory sources
     it reads), else `opencode debug paths` run with the private server's environment (its `config`
     line), so macOS and Windows are right too. Only if both fail, compute `$XDG_CONFIG_HOME/opencode`
     or `~/.config/opencode` and say it is a guess;
   - the other layers: the inline config (subharness's agents and `OPENCODE_CONFIG_CONTENT`), project
     config ignored, and `OPENCODE_CONFIG` or `OPENCODE_CONFIG_DIR` if set in the environment;
   - the private data folder (where `auth` writes) and the state folder;
   - for `shared` and URL server modes, only what is knowable (the server's own `GET /api/config`
     paths if it answers); say that paths of a remote server are unknown.
3. **Environment, by name only:** a variable that is present in the MCP server's environment, is
   **filtered out**, and whose exact name is one that some provider expects (any `env` name in
   `GET /api/integration`, custom providers included), with the fix (`add it to SUBHARNESS_PASS_ENV`).
   Names the filter excludes on purpose (`CLAUDE*`, `CCR_*`, `MCP_*`, `SUBHARNESS_*`: the host's session
   tokens) are never mentioned and never get that advice, and neither does a key-like name that no
   provider reads (for example `GITHUB_TOKEN`). Never a value, a length or a prefix.
4. **Providers in play** (every entry of `GET /api/provider`, whatever its `activation`, joined with
   `GET /api/integration`): per provider its id, its model count and one status:
   - `connected via env NAME` or `connected via saved credential` (a `connections` entry);
   - `not connected: expects NAME` (it has env names, none set, no `apiKey` in config);
   - `key set in the config file` (a boolean from `settings.apiKey` being present; the value is never read);
   - `no key to check` (no env names, no connection, no `apiKey`: it may need none, or a proxy may
     inject one; the line says "may still work" and does not call it broken).
   Credential ids, labels and values are not shown.
5. **The rest:** one line, "N other known providers; ask with `provider`". With `provider: "<words>"`
   it returns matching catalogue entries (id, name, env names, whether `key` login is offered). With
   `all: true` it returns the whole catalogue (about 4,000 tokens, said in the description).
6. **How to:** a ready-to-paste custom-provider snippet (OpenAI-compatible: `package`,
   `settings.baseURL`, `models`) and the exact terminal command to add a key (section 2) with the
   platform's syntax for setting `SUBHARNESS_STATE_DIR` when it is not the default. Which key route
   to suggest: a real key goes in with `auth login <provider id>` (the integration offers a `key`
   method even for a custom provider) or in an environment variable named by the provider's `env`;
   never as a literal `apiKey` in the config file. A placeholder `"settings.apiKey": "placeholder"`
   is suggested only where the user says a proxy injects the credential, or the provider needs no key.
   In `shared` and URL modes the `auth` command is not printed; the report says to use opencode's own
   `opencode auth login` for that server.

**No `reload` in this change** (the user, 2026-12-06). Editing the global config file is already
picked up live, so nothing needs a reload or a restart. Permissions are per tool name in most
harnesses, so a mutating argument would make every plain status check prompt; if a later gap shows
up (an edit that does not appear), the follow-up is a separate tool with its own name, calling
`POST /api/location/reload`, never an argument of `config` (a TODO, see below).

Failure to reach the server (not started, opencode missing) still returns sections 1 to 3 and the
`BackendUnavailable` message, so the report helps with the very problem it hits.

Secrets rule (tested in unit tests): no code path in the tool reads `GET /api/credential` or runs
`auth export`, and the `settings` of `GET /api/provider` are never read beyond the boolean above; a
test feeds a fake server whose `/api/provider` settings, `/api/integration` connections and
`/api/credential` responses all contain a sentinel secret (and sets a sentinel in a filtered
environment variable) and asserts the tool output never contains it.

### 2. `subharness-mcp auth`

A subcommand of the existing bundle (`mcp/src/server.ts` checks `argv[2] === "auth"` before starting
the MCP server), so `npx -y subharness-mcp auth ...` works for npm users and
`node <plugin>/mcp/dist/server.js auth ...` for plugin users (the `config` tool prints the exact
form).

- It resolves the state folder exactly as the server does (`SUBHARNESS_STATE_DIR`, else the
  platform default) and runs `opencode auth <sub> --standalone` with `XDG_DATA_HOME`, `XDG_STATE_HOME`
  and `XDG_CACHE_HOME` set to the private server's folders. The user's global config is read as usual.
- Subcommands: `login`, `logout`, `list` (pass-through, interactive, stdio inherited), and
  `import`. `export` is not offered. `login` is unverified against a second opencode process on a
  data folder a running server uses (only `import` is); the builder tests it first. If it does not
  work, ship `import` and `list` only, and the docs and the printed command say so (the key route
  is then an environment variable or `import`).
- If `SUBHARNESS_SERVER` in the command's own environment is `shared` or a URL, it refuses and says
  to use opencode's own `opencode auth login` for that server (the private folder would be unused).
  A user whose MCP config sets `SUBHARNESS_SERVER` but whose terminal does not is told by `config`
  (which knows the mode) not to use this command.
- `import [names...] | --all`: runs `opencode auth export <name>` in the user's own environment and
  pipes its stdout straight into `opencode auth import` in the private environment, with both
  processes' stdio connected directly (subharness code never holds the data). With neither names nor
  `--all` it refuses and says to pass names or `--all` (so unrelated OAuth tokens are not copied by
  accident). Output is only opencode's own count line. It is a copy: re-run after a key rotation.
- The server picks new credentials up live; the command says so ("no restart needed").
- Exit codes: opencode's own, or a clear message for "opencode not found" (same hint as the server).

### 3. Documentation

- **README "Keys and providers"** becomes three short recipes, each with a copy-paste example: a
  provider opencode knows (key as env variable), a custom OpenAI-compatible provider (config
  snippet; env variable or placeholder `apiKey` for proxy-injected setups), and a saved key
  (`auth login` / `auth import`). Add a "something not working?" pointer to the `config` tool. Keep
  the README short; detail goes to REFERENCE.md.
- **REFERENCE.md:** the `config` tool and its arguments, the `auth` command, a table of the config
  layers and the private folders, what the env filter passes, the "not verified" items turned into
  facts or caveats, and a note that `models` lists providers with no key.
- **Skill (`skills/subharness/SKILL.md`):** a "Helping configure a provider" section: call `config`
  first; never ask the user to paste a key into the chat; edit the config file with the harness's
  file tools (the user may have to approve; if it is refused, give the user the file path and the
  snippet); keys are added with the terminal command from `config`; confirm with `models` and one
  small read-only run. Bump the skill's `metadata.version`.
- **TODO.md:** remove #12 to #14 and the "opt-in way to use keys saved with `opencode auth`" item;
  add "auto-sync of opencode credentials (approach B)", and, only if the builder finds that a config
  edit does not show up live, "a separate `reload` tool (not an argument of `config`)".
- **AGENTS.md (plugin part), TODO #14:** one sentence in the npm-package facts: `server.json`'s
  `description` is capped at 100 characters by the MCP Registry schema.

## Constraints

- No em dashes in new text (house style); keep the README short.
- Public repo: no secrets, personal paths or account names in docs or tests; examples use invented
  provider names, or Reflection's public endpoint as the worked example.
- Every tool shape must register the new tool (or the shared helper does), and unknown parameters stay
  an error as for the existing tools. `mcp/dist/server.js` is rebuilt and committed
  (`node mcp/scripts/bundle.mjs`), and `bundle:check` must pass.
- Before any push: `bash scripts/ci.sh && node mcp/scripts/bundle.mjs --check &&
  claude plugin validate . && claude plugin validate . --profile directory`.
- One feature branch, one PR, the user merges. A minor version release follows when the user asks;
  it is also the first real test of npm publishing by OIDC through the shared workflow (a failure
  shows as ENEEDAUTH in `npm-publish`, with nothing published).

## Where people get stuck (from the user's walkthrough) and how the design answers it

1. **No permission to edit the config file** (a desktop harness usually asks instead of denying):
   the agent tries the edit, the user approves; if refused, `config` already told the agent the exact
   path and snippet to hand to the user.
2. **No way to find or stop the private server:** not needed. Config edits and keys are picked up
   live (verified for the provider list; the builder checks the model list). If an edit ever does
   not show, the user restarts the harness session, and the separate-`reload`-tool TODO applies.
3. **Checking that it worked:** `config` shows the provider as connected; `models` lists its models;
   the skill suggests one small read-only run.

## Left to the builder

Per-shape tool names and descriptions; exact output wording and layout; how the sentinel-secret test
is built; Windows command syntax in the printed hint; `opencode.jsonc` handling; the not-verified
items above; unit tests for `config` (fake backend), the env name scan and the `auth` argument
handling, and a real-opencode check for `auth import`.

## Review round (a fresh reader's questions, settled by the design author)

Seven questions came back; all were minor or already answered, and each is now in the sections above:
status for providers whose key can't be seen (a fourth status, "no key to check"); `login` as
provisional with an `import`-only fallback; which key route to print (real key via `auth login` or an
env variable, placeholder only for proxy or keyless); `auth` and `config` in `shared` and URL modes
(refuse, and do not print the command); `reload` first stayed an argument of `config`, then was
dropped by the user (2026-12-06) so that `config` is strictly read-only, with `models` left separate
and unchanged; the env near-miss advice limited to names a provider expects, never for the excluded
prefixes; the config path asked from opencode first, computed only as a flagged guess. The reviewer
also confirmed the code has no read-only tool annotations and that opencode has `--standalone` on
`auth`.

## As built (differences from the design above, 2026-12-06)

Found while building and in an independent review; all are live-checked against opencode 2.4.5 unless noted.

- `auth export` takes one optional target, so `auth import a b` is one `export | import` pipe per name; the
  export child gets the caller's environment, the import child the private `XDG_*` folders.
- opencode prints "Imported N credentials[, skipped M already present]" on **stderr**. `auth import` requires that
  line: N = 0 (and nothing skipped) or no line at all is a nonzero exit, and only that line of import's output is shown.
- The hint always sets `SUBHARNESS_STATE_DIR` (and `SUBHARNESS_OPENCODE_BIN` when set), because a terminal's default
  can differ from the MCP server's; on Windows both a cmd.exe and a PowerShell form are printed.
- `/api/config` also returns `{type: "document", path, info}` entries, and `info` is the whole parsed config (it can
  hold a literal key): only each entry's type and path are read. The document paths are the real config files.
- The provider and integration lists keep filling for seconds after the model list is non-empty (5 of 11 providers,
  330 of 336 integrations at the first poll): the first `config` call per location waits until the counts are stable.
- `integrationID` can be JSON `null` for a custom provider: the provider id is used.
- opencode resolves `{env:NAME}` while loading the config, so the API never shows the reference: the planned
  "reads env NAME" status is not possible and was left out.
- `config` lists only the known `SUBHARNESS_*` settings with values; any other `SUBHARNESS_*` variable is named
  without its value. `OPENCODE_CONFIG` and `OPENCODE_CONFIG_DIR` are named without values, in private mode only.
- The Environment section (names a provider expects) needs the catalogue, so it is missing when opencode is
  unreachable: that case returns sections 1, 2 and 5 (the design said 1 to 3).
- Verified live: `auth login` under a pseudo-terminal (key-entry provider), a real call through a custom provider with
  a placeholder `apiKey` (`aisdk:@ai-sdk/openai-compatible` and the plain package name both work), live pickup of a
  config edit. Not verified: OAuth `login`, `opencode.jsonc`, Windows, macOS.
