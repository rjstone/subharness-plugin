# DESIGN.md

A quick reference card: what the generator does, and which files and paths each coding harness
(or standard) looks for in a plugin repo. For people and agents. [`AGENTS.md`](AGENTS.md) has
the full layout, the conflicts between harnesses and how they are resolved; the per-harness
specs, with links to each harness's docs, are on the `maintenance` branch in
`.agents/skills/harness-plugin-template-specs/`. Checked against the docs on 2026-12-01.

All paths are relative to the repo root, which is the plugin. **gen** = written by the
generator; **opt** = add it when the plugin uses it; **[U]** = not confirmed in a primary doc.

## The generator

`node scripts/build.ts` (no dependencies; Node 22.18 or later runs the `.ts` directly).

**Reads**

| Input | Used for |
|---|---|
| `plugin.config.json` | name, version, description, author, URLs, keywords, icon, category, which `harnesses` are on, and per-file overrides (`claude`, `cursor`, `codex`, ...) deep-merged into one output |
| `skills/<name>/SKILL.md` frontmatter | validation (name = folder, `description`, `metadata.version`) and `skills/index.json` |
| `agents/*.md` frontmatter | `com.github.copilot/agents/<name>.agent.md` copies |
| `mcp/servers.json` (opt) | every MCP file, with each harness's variables |
| `assets/icon.png` (or `icon`) | `.claude-plugin/icon.png` copy; icon fields point at it |
| whether `GEMINI.md`, `hooks/hooks-cursor.json`, `.opencode/plugins/<name>.js`, `.pi/extensions/*` exist | the manifest fields that link them |

**Writes** (only for harnesses that are on; a file whose harness is off is deleted)

| Output | For |
|---|---|
| `plugin.json`, `mcp.json` | Agent Plugins 1.0 (Codex settings in `extensions["com.openai"]`) |
| `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `.claude-plugin/icon.png`, `.mcp.json` | Claude Code and the harnesses that read its layout |
| `.cursor-plugin/plugin.json` | Cursor |
| `.antigravity-plugin/plugin.json`, `mcp_config.json` | Antigravity |
| `gemini-extension.json` | Gemini CLI |
| `com.github.copilot/agents/*.agent.md` | Copilot CLI and VS Code |
| `.kimi-plugin/plugin.json` | Kimi Code |
| `.muse-plugin/plugin.json` | Muse (off by default) |
| `skills/index.json` | opencode HTTP skill catalog |
| `package.json` | always: dev scripts, plus Pi's `pi` key and opencode's `exports` when on |
| `cliff.toml` | always: git-cliff changelog config (commit link from `repository`, extra `commit_preprocessors` from `changelog`) |

`--check` writes nothing and exits 1 if any output is missing, stale or left over, or the
config or content has an error. `--root <dir>` runs it on another folder. Never edit an output
by hand: change the config or the inputs and rebuild.

## Agent Plugins (open standard 1.0.0)

- Manifest: root `plugin.json` with `$schema`
  `https://agent-plugins.org/schemas/1.0.0/plugin.schema.json` (closed schema). **gen**
- Skills: `skills/<name>/SKILL.md` (fixed location, no nesting).
- MCP: root `mcp.json` with `$schema` and a `type` on every server. **gen** (from `mcp/servers.json`)
- Vendor settings: `extensions["<reverse-domain>"]`. Variables: `${PLUGIN_ROOT}`, `${PLUGIN_DATA}`.
- 1.1.0 draft adds `displayName`, a root `hooks.json` and `assets/icon.png`.

## Agent Skills and `npx skills`

- Skill: `skills/<name>/SKILL.md`, frontmatter `name` (= folder) and `description`; optional
  `scripts/`, `references/`, `assets/` inside the skill folder.
- `npx skills add <owner>/<repo>` finds a root `SKILL.md`, then `skills/` (and `.curated/`,
  `.experimental/`, `.system/`, up to 3 levels), about 50 agent folders (`.agents/skills/`,
  `.claude/skills/`, ...), and skill paths declared in `.claude-plugin/plugin.json` or
  `marketplace.json`.
- `skills.sh.json` (opt, hand-written): groups the skills on the repo's skills.sh page.

## Claude Code

- Manifest: `.claude-plugin/plugin.json`. **gen**
- Marketplace (one plugin, `source: "./"`): `.claude-plugin/marketplace.json`. **gen**
- Skills `skills/`, commands `commands/*.md`, agents `agents/*.md`, hooks `hooks/hooks.json`
  (Claude schema), MCP `.mcp.json` (**gen**), LSP `.lsp.json`, `output-styles/`, `bin/`.
- Icon: an `icon` field read only by the directory listing; the template omits it and keeps a
  copy at `.claude-plugin/icon.png` **gen** [U: no doc names that location].
- Variables: `${CLAUDE_PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_DATA}`. Validate: `claude plugin validate .`.

## OpenAI Codex

- Manifest: root `plugin.json` (Agent Plugins) with settings in `extensions["com.openai"]`
  (`interface`, `hooks`). **gen**. `.codex-plugin/plugin.json` is only a fallback: not generated.
- Skills `skills/`, MCP `mcp.json`, hooks `hooks/hooks.json` unless `hooks` is set (the template
  sets `{}` so the Claude-schema file is not loaded).
- Icons: `interface.logo` and `composerIcon` as `./assets/icon.png`.
- Marketplace: `.agents/plugins/marketplace.json`; it also reads `.claude-plugin/marketplace.json`.

## GitHub Copilot CLI

- Manifest: root `plugin.json` with an Agent Plugins 1.0.0 or 1.1.0 `$schema` **gen**; else the
  legacy lookup `.plugin/plugin.json`, `plugin.json`, `.github/plugin/plugin.json`,
  `.claude-plugin/plugin.json`.
- With the Agent Plugins form: `skills/`, `mcp.json`, and extras in `com.github.copilot/`:
  `agents/*.agent.md` (**gen**), `commands/`, `rules/`, `hooks/hooks.json`, `lsp.json`.
- Marketplace lookup: `marketplace.json`, `.plugin/`, `.github/plugin/`, `.claude-plugin/`.

## VS Code agent plugins

- Detects: root `plugin.json` with the Agent Plugins `$schema` **gen**, Copilot `plugin.json`,
  `.claude-plugin/plugin.json`, `.plugin/plugin.json`.
- Agent Plugins form: same paths as Copilot CLI (`skills/`, `mcp.json`, `com.github.copilot/`),
  plus `automations/*.automation.md`.
- Marketplaces: setting `chat.plugins.marketplaces`; a dev copy: `chat.pluginLocations`.

## Cursor

- Manifest: `.cursor-plugin/plugin.json` **gen** (or a root Agent Plugins `plugin.json`, skills
  and MCP only; which wins is [U]).
- Defaults: `skills/`, `rules/` (`.md`, `.mdc`), `agents/`, `commands/`, `hooks/hooks.json`,
  `mcp.json` (no dot). Any path field in the manifest replaces that folder.
- The template links `hooks: "./hooks/hooks-cursor.json"` (Cursor schema) and
  `mcpServers: "./.mcp.json"`; `logo: "assets/icon.png"`, plus `displayName` (as Cursor's
  official plugin-template does).
- Variables: `${CURSOR_PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_ROOT}`. Local install:
  `~/.cursor/plugins/local/<name>/`.

## Google Antigravity

- Manifest: `.antigravity-plugin/plugin.json` **gen** (wins over a root `plugin.json`).
- Skills `skills/` (manifest `skills` adds folders), MCP `mcp_config.json` **gen**
  (`serverUrl` for HTTP), agents `agents/<name>.md`, rules `rules/`, hooks root `hooks.json`
  (Antigravity schema; not generated), `assets/`, `scripts/`.
- Warns about (ignores): `.mcp.json`, `mcp.json`, root `AGENTS.md`/`GEMINI.md`,
  `hooks/hooks.json`, `commands/`. Validate: `agy plugin validate`.

## Gemini CLI

- Manifest: root `gemini-extension.json` **gen** (`name`, `^[a-zA-Z0-9-]+$`, names the install
  folder and should match the folder name, so it carries the repo name). MCP servers inline in `mcpServers` (`httpUrl` for HTTP).
- `GEMINI.md` (opt, context file), `commands/*.toml`, `skills/`, `agents/*.md`,
  `hooks/hooks.json` (Gemini's own schema and events; unknown events are skipped with a
  warning), `policies/*.toml`.
- Variables: `${extensionPath}`, `${workspacePath}`. Gallery: repo topic `gemini-cli-extension`.

## Qwen Code

- Reads the root Agent Plugins `plugin.json` **gen** (skills and stdio or HTTP MCP from
  `mcp.json` only; other folders ignored).
- Native `qwen-extension.json` (opt, not generated): `commands/`, `skills/`, `agents/`,
  `workflows/`, `QWEN.md`. Converts `gemini-extension.json` and Claude plugins on install.

## Kiro

- Manifest: root `plugin.json` **gen** (Kiro also requires `version`, `description`, `author`,
  `keywords`), or legacy `POWER.md`.
- Only `skills/<name>/SKILL.md` and root `mcp.json` are documented.

## Factory Droid

- Reads `.factory-plugin/` if present, else copies `.claude-plugin/` **gen** to it at install.
- `skills/`, `commands/`, `droids/` (Claude `agents/*.md` merged in), `output-styles/`,
  `hooks/hooks.json`, MCP `mcp.json` (`.mcp.json` is used only when there is no `mcp.json`).
- Installs only through a marketplace (`.factory-plugin/` or `.claude-plugin/marketplace.json`).
- Variables: `DROID_PLUGIN_ROOT` / `CLAUDE_PLUGIN_ROOT`, `DROID_PLUGIN_DATA` / `CLAUDE_PLUGIN_DATA`.

## Augment Auggie

- Reads `.augment-plugin/` or `.claude-plugin/` **gen** (`plugin.json`, `marketplace.json`).
- Claude layout: `commands/`, `agents/`, `skills/`, `hooks/hooks.json`, `.mcp.json`.
- Variables (hooks): `${AUGMENT_PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_ROOT}`.

## JetBrains Junie CLI

- Marketplace: `.junie-extension/marketplace.json` or `.claude-plugin/marketplace.json` **gen**.
- Per extension: `extension.json` [U], `skills/`, `agents/`, `guidelines/`, `hooks/hooks.json`;
  MCP at `mcp/.mcp.json` in JetBrains' own repo [U].
- Variables (hooks): `${JUNIE_EXTENSION_ROOT}`, `${CLAUDE_PLUGIN_ROOT}`.

## Devin

- Manifest lookup: `.devin-plugin/plugin.json`, then `.claude-plugin/plugin.json` **gen**, then
  root `plugin.json` **gen**.
- `skills/`, root `AGENTS.md` (always-on rule), `rules/*.md`, `agents/`, root `hooks.json`,
  `.mcp.json` (then `mcp.json` for Agent Plugins plugins).

## Hermes Agent

- Portable: root Agent Plugins `plugin.json` **gen** with `skills/` and `mcp.json`.
- Native (opt, not generated): `plugin.yaml` and `__init__.py` at the root. Which form wins when
  both exist is [U].

## Kimi Code

- Manifest: root `kimi.plugin.json`, else `.kimi-plugin/plugin.json` **gen**.
- `skills` must be set (`"./skills/"`) for `skills/` to load; `agents/` is found by default;
  `commands`, `mcpServers`, `hooks` are manifest fields.
- Install: `/plugins install https://github.com/<owner>/<repo>`.

## Muse

- `.muse-plugin/plugin.json` **gen** (off by default): `schemaVersion` 1, `compat.manifestDir`,
  skills listed one by one in `capabilities.skills[]`. A root Agent Plugins `plugin.json` takes
  over; this file is then an overlay with the same `name`.
- Marketplaces: `marketplace.json`, `.agents/plugins/marketplace.json`,
  `.claude-plugin/marketplace.json` **gen**. Install: `muse plugins marketplace add <name>
  <owner>/<repo>`, then `muse plugins install <plugin>@<name>`.

## opencode

- Code plugin: `package.json` `exports["."]` **gen** (when on) pointing at
  `.opencode/plugins/<name>.js` (opt); a folder without `exports` uses root `server`/`index` files
  (`index.js`, opt).
- Skills only: `skills/index.json` **gen**, `{"skills":[{name, version, files}]}`, used by
  adding the raw `skills/` URL to `skills` in `opencode.json`.

## Pi

- `package.json` **gen**: keyword `pi-package` and `pi.skills: ["./skills"]`;
  `pi.extensions` lists `.pi/extensions/*.ts` (opt), which Pi would not find by itself.
- Without a `pi` key Pi looks in `extensions/`, `skills/`, `prompts/`, `themes/`.

## Cline

- `package.json` `cline.plugins[{paths, capabilities}]` pointing at `.ts`/`.js` entry files
  (opt, not generated; the template documents a `cline/` folder). Install:
  `cline plugin install <git-url>`.
- Skills: `.cline/skills/`, `.clinerules/skills/`, `.claude/skills/`, `~/.cline/skills/`; a root
  `skills/` is not read.

## Amp

- No manifest: a module `<name>/index.ts` (or a single file) in `.amp/plugins/` or
  `~/.config/amp/plugins/` (the template documents an `amp/` folder; not generated). Skills are
  not scanned: the module registers each `skills/<name>/` folder in code.
- Skills outside plugins: `.agents/skills`, `.claude/skills` and Amp's config folders;
  `amp skill add <owner>/<repo>` installs a repo's skills.
