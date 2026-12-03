// The plugin's two opencode agents, in the opencode 2.4.4 config shape (`agents` in OPENCODE_CONFIG_CONTENT):
// rules are {action, resource, effect}, action = tool name, resource = a glob over the tool's target (for
// `shell`, the literal command text), and the last matching rule wins. Read-only is enforced by these rules,
// not by the prompt. Evidence: docs/research/2026-12-03-opencode-spikes.md, Q3 and Q6.

interface Rule { action: string; resource: string; effect: "allow" | "deny" }

/**
 * Shell commands the read-only agent may run. A trailing " *" also matches the bare command. A trailing
 * `*` alone lets redirects through (spike Q6), so READER_SHELL_DENY is placed after these allows.
 */
export const READ_ONLY_COMMANDS: readonly string[] = Object.freeze([
  "grep *",
  "rg *",
  "ls *",
  "cat *",
  "head *",
  "tail *",
  "wc *",
  "find *",
  "git log *",
  "git diff *",
  "git show *",
  "git status *",
]);

/** Shell metacharacters that write (redirects) or chain/substitute commands. */
const SHELL_METACHARACTERS = [">", "<", ";", "&", "|", "$(", "`", "\n"];

/** Options of allowed commands that write files or run other programs. */
const DANGEROUS_OPTIONS = [
  "find *-exec*", // -exec and -execdir
  "find *-delete*",
  "find *-fprint*", // -fprint, -fprint0, -fprintf
  "find *-fls*",
  "find *-ok*", // -ok and -okdir
  "git -c*", // git -c key=value <cmd> (e.g. core.pager)
  "git * -c*",
  "git *--output*",
  "git * -o*",
  "git *--ext-diff*", // runs diff.external from the repo config
  "rg *--pre*", // rg --pre <program> runs it on every file
];

const READER_SHELL_DENY: readonly string[] = [...SHELL_METACHARACTERS.map((m) => `*${m}*`), ...DANGEROUS_OPTIONS];

const deny = (action: string, resource = "*"): Rule => ({ action, resource, effect: "deny" });
const allow = (action: string, resource = "*"): Rule => ({ action, resource, effect: "allow" });

/**
 * opencode's defaults `ask` before reading .env files; nobody answers a subagent's question, so decide
 * here: secrets stay unread, the example file is fine.
 */
const ENV_FILES: Rule[] = [deny("read", "*.env"), deny("read", "*.env.*"), allow("read", "*.env.example")];

const READER_SYSTEM = [
  "You are a read-only research subagent. You cannot change anything: editing and writing files are",
  "disabled, and the shell runs only these read-only commands: " + READ_ONLY_COMMANDS.map((c) => c.replace(/ \*$/, "")).join(", ") + ".",
  "Redirects, pipes into other programs, command chaining and anything else are refused.",
  "Prefer the read, glob and grep tools. Read each relevant whole file once instead of in small pieces,",
  "and do not read the same file again. Answer as soon as you can answer the brief, concisely, citing",
  "file paths and line numbers.",
].join("\n");

const EDITOR_SYSTEM = [
  "You are an editing subagent. You work in an isolated worktree that is your working directory.",
  "Change only what the brief asks: no unrelated refactors, renames or formatting changes.",
  "Never commit, push, create branches or otherwise change git history; leave your changes uncommitted.",
  "Never create, change or delete files outside your working directory.",
  "When done, reply with a short summary of what you changed and anything you could not do.",
].join("\n");

/** The plugin's agents, keyed by agent id, for OpencodeBackend's extraAgents. A fresh object each call. */
export function pluginAgents(): Record<"subharness-reader" | "subharness-editor", unknown> {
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
        ...ENV_FILES,
      ],
    },
    "subharness-editor": {
      description: "Editing subagent: changes files in an isolated worktree, never commits",
      mode: "subagent",
      system: EDITOR_SYSTEM,
      permissions: [allow("edit"), allow("write"), allow("shell"), ...ENV_FILES],
    },
  };
}
