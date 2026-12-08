---
name: subharness
description: Use when delegating a task to another model or provider through the subharness MCP tools - offloading grunt work to a free or cheap opencode model, getting a second opinion from a different model, or running several subagents in parallel - and when reviewing or merging the worktree an editing subagent left behind.
license: MIT
metadata:
  author: rjstone
  source: https://github.com/rjstone/subharness-plugin
  version: "0.4.0"
---

# subharness

The subharness tools start subagents on any model opencode can reach. They are named like your
harness's own subagent tools (for example `agent`, `invoke_agent`, `spawn_agent`, `spawn_subagent` or `task`), with
companions to continue, wait for, stop and list tasks, to list models and to report the configuration (`config`); their descriptions say
they run on an opencode model. This skill names them by what they do ("the start tool", "the
wait tool"); take the exact tool and parameter names from the tool descriptions. The subagent
runs in opencode, not in your harness: it sees nothing of your conversation, and its report
comes back as the tool result.

## When to delegate

- Grunt work with a clear finish line: summarizing files, finding where something is defined,
  drafting a small change, checking a list of files against a rule.
- A second opinion from a different model family on a plan, a diff or a bug theory.
- Several independent questions at once: start each in the background, then wait for all of
  them with the wait tool and a list of their ids.

Keep work that needs your judgment, your conversation's context or secrets in your own hands.

## Write a self-contained brief

The prompt is everything the subagent knows. Include:

- the goal and what "done" looks like;
- the files, paths or names involved (it can read the project, but tell it where to start);
- constraints (what not to touch, which style to follow);
- the shape of the answer you want (a list, file:line references, a short verdict).

Ask for a concise answer; you pay for long reports in your own context.

## Read-only or editing

- Default: read-only (`subharness-reader`). It reads and searches with opencode's tools and runs
  only a few read-only shell commands (ls, cat, head, wc, pwd, git status/log/diff/show). It stays
  inside the project directory (give paths relative to it), never reads `.env` files or key
  folders such as `.ssh`, and has no web access. Use it for questions and reviews. Limit: its
  file tools follow symlinks, so a link in the project that points elsewhere lets it read there;
  the result warns about tracked links like that. `/`, the home folder and folders above it are
  refused as project directory.
- Editing: set `role: "editor"` (or the type `subharness-editor`; in most shapes a harness's
  `isolation: "worktree"` or Antigravity's `Workspace: "branch"` means an editor in a worktree) and
  **always say `worktree`**: `true` works in a new git worktree on its own branch (your tree is
  untouched; the project must be a git repository, and repos that track symlinks pointing outside
  the repo are refused), `false` edits the project directory itself. A harness's "no isolation" stays
  read-only. In a shape without a type field (Grok, Cline) only `worktree: true` can get an editor;
  elsewhere name `subharness-editor` with `worktree: false`.
- An editor's shell is `shell`: `sandbox` (default on subharness's own server: OS-sandboxed, so it can run
  builds, tests and `git add`/`git commit`), `none` (no shell, so no commits), `allowlist` (only the
  commands the user listed) or `unsandboxed` (only if the user allowed it). The user's
  `SUBHARNESS_SHELL_MODES` caps what you may ask for; a refusal names the setting, so tell the user
  rather than retrying another mode. The sandbox confines writes, not reads, and git denies
  (push, rebase, reset, checkout, branch, ...) are best effort. If the `config` tool says the sandbox is
  unavailable, a `sandbox` shell is unconfined: suggest the `subharness-setup` skill.
- Using it for subagent-driven development: the implementer is an editor with `worktree: false`
  and `shell: sandbox` (it commits in the branch you are on) and needs a `model`; the reviewer is a reader
  that reads `git diff BASE..HEAD` and files under `.superpowers/`.
- Only these two types exist in this version: opencode's own agents (`build`, `general`, ...) are
  refused. Both have only opencode's file tools (and the shell as above): tools from your opencode
  MCP servers or plugins are not available to them.

## Choose a model

Call the models tool (optionally with a filter of words from the id or name, such as a provider)
and pass the `provider/model` id, or loose words like `"kimi k3"`, as the start tool's model.
Models marked `free` cost nothing but have usage limits: a 429 / free-limit error fails the task
with the provider's message. There is no automatic fallback: pick another model and continue the
task or start again. Without a model, the server's configured default is used, if any.

## Long runs and follow-ups

- A foreground call that runs past the server's limit moves to the background and returns the
  task's id. Collect it with the wait tool (it waits a bounded time; if the status is still
  `running`, wait again). Some harnesses' shapes always run in the background.
- Continuing (a separate tool, or the start tool's resume parameter; Gemini CLI and Cline have
  neither) sends a finished, stopped or interrupted task a new message with its earlier context
  (and the same worktree). Use it for follow-up questions or "now fix what you found".
- The stop tool interrupts a task and returns what it produced so far.
- The list tool shows tasks with status and worktree paths, also those of other windows.
- A task cut off by a restart shows `interrupted`; continuing it resumes it. A task another
  window's server is running can only be continued or stopped from that window.

## Review and merge a worktree

The report of an editing run ends with the worktree path, the branch and the changed files.
The changes are uncommitted, or already committed on the branch when the editor had a shell and committed. Review the whole diff before anything else, new files
included, and before you commit, build, lint or test in the worktree:

```sh
git -C <worktree> add -A
git -C <worktree> diff --cached --stat
git -C <worktree> diff --cached
```

Look hard at files that run code on your machine when you commit or use tools in the repo:
git hooks (`.husky/`, `.githooks/`, whatever `core.hooksPath` points to), `package.json`
scripts, lint-staged, eslint and prettier configs, `Makefile`, CI files (`.github/workflows/`
and the like). Committing or running tools may execute them.

To take the changes without running the repo's hooks, either apply them in your tree (run from
your tree; new files are kept):

```sh
git -C <worktree> add -A && git -C <worktree> diff --cached --binary | git apply --index
```

or commit inside the worktree with hooks off and merge the branch the same way:

```sh
git -C <worktree> -c core.hooksPath=/dev/null commit --no-verify -m "<message>"
git -c core.hooksPath=/dev/null merge --no-verify <branch>
```

To discard: `git worktree remove <worktree>` (add `--force` while it has uncommitted changes)
and `git branch -D <branch>`. subharness never deletes worktrees itself.

If a report says the worktree `.git` was modified and restored, treat the run's changes as
untrusted and discard the worktree.

## Helping configure a provider

When a model or provider the user wants is missing, or a task fails with an authentication or
"model not found" error:

1. Call the config tool (read-only, no arguments needed). It names the file to edit, lists the
   providers in play with whether each has a key, names a variable that is set but not passed on,
   and gives a snippet and the exact terminal command for adding a key.
2. **Never ask for a key in chat, and never put one in a file you write.** Keys go in through the
   terminal command the report prints (`auth login`, or `auth import` to copy keys the user saved in
   opencode), or in an environment variable the user sets.
3. For a custom provider, edit the config file the report names with your own file tools (merge the
   `providers` entry into an existing file). If your harness refuses the edit, give the user the path
   and the snippet to paste. A change shows up at once; no restart.
4. Confirm with the models tool (a provider with no key can still list models, so this only proves
   the entry loaded) and one small read-only run with that model.
5. In shared or URL server modes the report does not offer the `auth` command: tell the user to
   use opencode's own `auth login` for that server.
