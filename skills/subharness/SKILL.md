---
name: subharness
description: Use when delegating a task to another model or provider through the subharness MCP tools (agent, send_message, wait, stop, list, models) - offloading grunt work to a free or cheap opencode model, getting a second opinion from a different model, or running several subagents in parallel - and when reviewing or merging the worktree an editing subagent left behind.
license: MIT
metadata:
  author: rjstone
  source: https://github.com/rjstone/subharness-plugin
  version: "0.1.0"
---

# subharness

The subharness tools start subagents on any model opencode can reach. The subagent runs in
opencode, not in your harness: it sees nothing of your conversation, and its report comes back
as the tool result.

## When to delegate

- Grunt work with a clear finish line: summarizing files, finding where something is defined,
  drafting a small change, checking a list of files against a rule.
- A second opinion from a different model family on a plan, a diff or a bug theory.
- Several independent questions at once: start each with `run_in_background: true`, then
  `wait` for all of them with a list of task ids.

Keep work that needs your judgment, your conversation's context or secrets in your own hands.

## Write a self-contained brief

The `prompt` is everything the subagent knows. Include:

- the goal and what "done" looks like;
- the files, paths or names involved (it can read the project, but tell it where to start);
- constraints (what not to touch, which style to follow);
- the shape of the answer you want (a list, file:line references, a short verdict).

Ask for a concise answer; you pay for long reports in your own context.

## Read-only or editing

- Default: read-only (`subharness-reader`). It reads and searches with opencode's tools and runs
  only a few read-only shell commands (ls, cat, head, wc, pwd, git status/log/diff/show). It stays
  inside the project directory (give paths relative to it), never reads `.env` files, and has no
  web access. Use it for questions and reviews.
- Editing: set `isolation: "worktree"` (type `subharness-editor`). The subagent works in a
  new git worktree on its own branch; your working tree is never touched. By default it has no
  shell, so it cannot run builds or tests. The project must be a git repository, and repos that
  track symlinks pointing outside the repo are refused.
- Only these two types exist in this version: opencode's own agents (`build`, `general`, ...) are
  refused. Both have only opencode's file tools (and the shell as above): tools from your opencode
  MCP servers or plugins are not available to them.

## Choose a model

Call `models` (optionally with a `filter` of words from the id or name, such as a provider) and
pass the `provider/model` id, or loose words like `"kimi k3"`. Models marked `free` cost nothing but have
usage limits: a 429 / free-limit error fails the task with the provider's message. There is no
automatic fallback: pick another model and call `send_message` or start again. Without a
`model`, the server's configured default is used, if any.

## Long runs and follow-ups

- A foreground call that runs past the server's limit moves to the background and returns a
  `task_id`. Collect it with `wait` (it waits a bounded time; if the status is still
  `running`, call `wait` again).
- `send_message` continues a finished, stopped or interrupted task with its earlier context
  (and the same worktree). Use it for follow-up questions or "now fix what you found".
- `stop` interrupts a task and returns what it produced so far.
- `list` shows tasks with status and worktree paths, also those of other Claude Code windows.
- A task cut off by a restart shows `interrupted`; `send_message` resumes it. A task another
  window's server is running can only be continued or stopped from that window.

## Review and merge a worktree

The report of an editing run ends with the worktree path, the branch and the changed files.
The changes are left uncommitted. Review before taking anything:

```sh
git -C <worktree> status
git -C <worktree> diff
```

To take the changes, commit them in the worktree and merge the branch, or apply the diff in
your tree (`git -C <worktree> diff | git apply`). To discard: `git worktree remove <worktree>`
and `git branch -D <branch>`. subharness never deletes worktrees itself.

If a report says the worktree `.git` was modified and restored, treat the run's changes as
untrusted and discard the worktree.
