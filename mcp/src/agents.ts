// The plugin's two opencode agents, in the opencode 2.4.4 config shape (`agents` in OPENCODE_CONFIG_CONTENT):
// rules are {action, resource, effect}, action = tool name, resource = a glob over the tool's target (for
// `shell`, the literal command text), and the last matching rule wins. Read-only is enforced by these rules,
// not by the prompt. Evidence: docs/research/2026-12-03-opencode-spikes.md, Q3 and Q6.

interface Rule { action: string; resource: string; effect: "allow" | "deny" }

/**
 * Shell commands the read-only agent may run, with or without arguments (a trailing " *" also matches the
 * bare command). None of them writes or runs a program unless an option says so; READER_SHELL_DENY, placed
 * after these allows (last match wins), denies those options and every way to spell them indirectly.
 * Searching goes through opencode's own glob and grep tools, not find/grep/rg.
 */
export const READ_ONLY_COMMANDS: readonly string[] = Object.freeze([
  "ls *",
  "cat *",
  "head *",
  "wc *",
  "pwd *",
  "git status *",
  "git log *",
  "git diff *",
  "git show *",
]);

/**
 * opencode 2.4.4 matches a rule against the raw text of each command part, before the shell removes quotes
 * or expands anything (spike Q6, task-6 review), with this glob: both texts have every `\` replaced by `/`
 * first; `*` = any characters, `?` = one character, no escape for either; a trailing " *" is optional.
 * So characters that let a word be spelled indirectly are denied outright, except three that no rule can
 * name: `\` (seen as `/`; handled below), and `*` and `?` (only glob-expand to names that already exist,
 * see the comment on GIT_OPTION_PREFIXES).
 */
const DENIED_CHARACTERS = [
  ">", "<", ";", "&", "|", "\n", "\r", "\t", // redirect, chain; tab separates words too, so options hide behind it
  "'", "\"", "$", "`", "{", "}", "[", "~", "=", // quoting, expansion, substitution, brace/tilde expansion, option values
];

/**
 * git options that write files (--output), run programs (--ext-diff, --textconv, -c core.pager=..., --exec-path,
 * --paginate, --show-signature runs gpg), read outside the repo (--no-index, -C) or take an order file
 * (-O); `--sh` also takes `git status --short` (use -s). git accepts any unambiguous
 * prefix of a long option, so deny by prefix. A word whose dashes are escaped with `\` shows up with a `/`
 * (`-\-output` is `-/-output`), so words starting `/-`, `-/` or `--/` are denied too.
 * Not covered, on purpose: a repo whose own config runs programs (core.fsmonitor, diff.external) or that ships
 * files named like options for `*` to expand into: reading a hostile repo is a trust decision, like opening it.
 */
const GIT_OPTION_PREFIXES = ["--o", "--e", "--no-i", "--n/", "--no/", "--no-/", "--t", "--p", "--sh", "-c", "-C", "-O", "/-", "-/", "--/"];


/** `<cmd> <prefix>...` as the first argument or any later one. */
const argument = (cmd: string, prefix: string) => [`${cmd} ${prefix}*`, `${cmd} * ${prefix}*`];

const READER_SHELL_DENY: readonly string[] = [
  ...DENIED_CHARACTERS.map((c) => `*${c}*`),
  ...GIT_OPTION_PREFIXES.flatMap((p) => argument("git", p)),
];

const deny = (action: string, resource = "*"): Rule => ({ action, resource, effect: "deny" });
const allow = (action: string, resource = "*"): Rule => ({ action, resource, effect: "allow" });

/**
 * opencode's defaults `ask` before the read tool opens a .env file; nobody answers a subagent's question, so
 * decide here. This only keeps the read tool from hanging: the reader's `cat .env` still works.
 */
const ENV_FILES: Rule[] = [deny("read", "*.env"), deny("read", "*.env.*"), allow("read", "*.env.example")];

/**
 * Keeps an agent inside its session directory (the worktree): opencode 2.4.4 checks the `external_directory`
 * permission before a tool touches a path outside the session's directory (read, edit, write, glob, grep, and
 * the directories a shell command names). Denied outright, since nobody can answer an `ask`.
 */
export const CONFINE_TO_DIRECTORY: readonly Rule[] = Object.freeze([deny("external_directory")]);

/**
 * Tools an editing agent never gets: `execute` (a JS sandbox that can schedule automations outliving the task
 * and manage git worktrees) and the web (`webfetch`, `websearch`: nothing it read leaves the machine).
 */
export const EDITOR_DENIED_TOOLS: readonly Rule[] = Object.freeze([deny("execute"), deny("webfetch"), deny("websearch")]);

/**
 * No edit or write on a `.git` file or folder anywhere in the worktree (the resource is the tool's path, relative
 * or absolute). A replaced `.git` could point git at a hostile config; subharness's own git calls never read it
 * (worktree.ts), and these rules keep the agent from changing it at all.
 */
export const PROTECT_GIT: readonly Rule[] = Object.freeze(
  ["edit", "write"].flatMap((tool) => gitNames().flatMap((x) => [x, `${x}/**`, `**/${x}`, `**/${x}/**`].map((p) => deny(tool, p)))),
);

/**
 * No edit or write on opencode's project config in the worktree: a `.opencode` folder (plugins, tools, commands,
 * its own opencode.json) and `opencode.json` / `opencode.jsonc` files. opencode loads a plugin placed there into
 * the server process on the host, even mid-run (its file watcher reloads plugins), so writing one would run code
 * outside every rule here. Every case spelling is covered (opencode matches paths case-sensitively, but macOS and
 * Windows file systems do not): the letters o, e, c, d (and s, n of json) are enumerated in both cases and the
 * other letters are `?` (one character, any case), since enumerating all 2^13 spellings of `opencode.jsonc` would
 * make the rule list too long to pass to opencode. The trailing `*` also takes `.opencode.`, `opencode.jsonc`,
 * Windows' trailing dots and spaces and everything below the folder; `o?e?c?~*` takes the 8.3 short names
 * (`OPENCO~1`, `OPENCO~1.JSO`). A few unrelated names of the same shape (`.overcode`) are denied too.
 */
export const PROTECT_OPENCODE: readonly Rule[] = Object.freeze(
  ["edit", "write"].flatMap((tool) =>
    [".o?e?c?d?*", "o?e?c?d?.?s?n*", "o?e?c?~*"].flatMap(caseVariants).flatMap((x) => [x, `**/${x}`].map((p) => deny(tool, p)))),
);

/** Every spelling of `s` with each letter in either case (`?`, `.` and other characters stay as they are). */
function caseVariants(s: string): string[] {
  let out = [""];
  for (const ch of s) {
    const both = ch.toLowerCase() === ch.toUpperCase() ? [ch] : [ch.toLowerCase(), ch.toUpperCase()];
    out = out.flatMap((prefix) => both.map((c) => prefix + c));
  }
  return out;
}

/**
 * Every spelling a case-insensitive file system (macOS, Windows) maps to `.git`: each letter case of `.git`,
 * Windows' 8.3 short name `git~1` and the trailing-dot form `.git.` that Windows strips.
 */
function gitNames(): string[] {
  return caseVariants("git").flatMap((g) => [`.${g}`, `${g}~1`, `.${g}.`]);
}

/**
 * Session rules for every isolated (worktree) session, applied on top of the agent's own rules, so they also
 * bind opencode's built-in agents. external_directory does not cover paths inside a shell command's arguments
 * or redirects (`touch /elsewhere/f` runs), so unless `editorShell` the shell is denied outright (a catch-all
 * deny placed last removes the tool, spike Q6).
 */
export function isolationRules(editorShell: boolean): Rule[] {
  return [...CONFINE_TO_DIRECTORY, ...EDITOR_DENIED_TOOLS, ...PROTECT_GIT, ...PROTECT_OPENCODE, ...(editorShell ? [] : [deny("shell")])];
}

const READER_SYSTEM = [
  "You are a read-only research subagent. You cannot change anything: editing and writing files are",
  "disabled, and the shell runs only these read-only commands: " + READ_ONLY_COMMANDS.map((c) => c.replace(/ \*$/, "")).join(", ") + ".",
  "Use plain words as arguments: quotes, backslashes, `$`, `=`, `~`, braces, brackets, redirects and",
  "command chaining are refused, and so are git options that write files or run programs.",
  "Use the read, glob and grep tools to find and read files. Read each relevant whole file once instead of in small pieces,",
  "and do not read the same file again. Answer as soon as you can answer the brief, concisely, citing",
  "file paths and line numbers.",
].join("\n");

function editorSystem(shell: boolean): string {
  return [
    "You are an editing subagent. You work in an isolated worktree that is your working directory.",
    "Change only what the brief asks: no unrelated refactors, renames or formatting changes.",
    "Never commit, push, create branches or otherwise change git history; leave your changes uncommitted.",
    "Never create, change or delete files outside your working directory.",
    ...(shell ? [] : ["You have no shell: use the read, glob, grep, edit and write tools. You cannot run builds or tests; say so in your summary if the brief asked for them."]),
    "When done, reply with a short summary of what you changed and anything you could not do.",
  ].join("\n");
}

/**
 * The plugin's agents, keyed by agent id, for OpencodeBackend's extraAgents. A fresh object each call.
 * `editorShell` (SUBHARNESS_EDITOR_SHELL, default off) gives the editor a shell.
 */
export function pluginAgents(o: { editorShell?: boolean } = {}): Record<"subharness-reader" | "subharness-editor", unknown> {
  const shell = o.editorShell === true;
  return {
    "subharness-reader": {
      description: "Read-only subagent: researches and answers questions, cannot change files",
      mode: "subagent",
      system: READER_SYSTEM,
      permissions: [
        deny("shell"), // default first: a catch-all deny placed last removes the shell tool (spike Q6)
        ...READ_ONLY_COMMANDS.map((c) => allow("shell", c)),
        ...READER_SHELL_DENY.map((c) => deny("shell", c)),
        deny("edit"),
        deny("write"),
        deny("execute"), // JS sandbox that can call other tools
        deny("subagent"), // another agent could have write access
        deny("webfetch"), // no sending what it read anywhere
        deny("websearch"),
        ...ENV_FILES,
      ],
    },
    "subharness-editor": {
      description: "Editing subagent: changes files in an isolated worktree, never commits",
      mode: "subagent",
      system: editorSystem(shell),
      permissions: [allow("edit"), allow("write"), shell ? allow("shell") : deny("shell"), ...ENV_FILES, ...CONFINE_TO_DIRECTORY, ...EDITOR_DENIED_TOOLS, ...PROTECT_GIT, ...PROTECT_OPENCODE],
    },
  };
}
