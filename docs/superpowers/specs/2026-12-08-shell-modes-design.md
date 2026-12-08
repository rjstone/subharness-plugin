# Shell modes, a required worktree flag and a setup skill (design)

Date: 2026-12-08. Status: approved by the user; plan next.
Research: `docs/research/spikes/q8-shell-confine.mjs` (+ `output/`) on this branch.

## Why

subharness subagents should be able to fill the roles in superpowers' subagent-driven-development (SDD):
an **implementer** that edits, runs tests and commits in the branch's existing working tree, and a
**reviewer** that reads `git diff BASE..HEAD` and files under `.superpowers/`. Today the editor has no
shell (or a fully unconfined one), always gets a new worktree and never commits; the reader refuses
dot paths and revision ranges. Feedback in `docs/acceptance/TESTING-claude.md` says the same: too restrictive.

## Findings that shape it

- opencode 2.4.5 permission rules cannot confine a shell (q8): they block `cd <outside>` and an outside
  `workdir`, nothing in arguments, redirects, `bash -c`, interpreters, `eval`, scripts or symlinks; reads
  outside are not blocked either. Running tests runs agent-written code, which no command rule can see.
- `opencode-sandbox` (npm; github.com/isanchez31/opencode-sandbox-plugin, 0.7.1 on 2026-12-07) wraps
  every v2 `shell` call with `@anthropic-ai/sandbox-runtime`: Seatbelt on macOS, bubblewrap on Linux,
  Windows passes through in `permissive` mode. Writes only to project dir, git worktree and tmp; credential
  dirs unreadable; network allowlist; `.git/hooks`, `.git/config` and a worktree's `.git` file write-protected.
  Loaded with `"plugins": ["opencode-sandbox"]`, installed from npm by opencode on first start.
  Config sources in order: `OPENCODE_SANDBOX_CONFIG` (JSON), `OPENCODE_SANDBOX_CONFIG_PATH`, then
  **`.opencode/sandbox.json` inside the project** (agent-writable), then user files.

## Goals

- `agent` takes `worktree` (boolean, **required**) and `shell` (optional, default `sandbox`).
- Default editing shell is OS-sandboxed where the OS allows; permissive (runs unsandboxed when it can't).
- The user, not the calling agent, decides which shell modes may be requested.
- A reader can do an SDD review.
- A `subharness-setup` skill tells an agent or user what to install.
- `config` says plainly whether the sandbox is really active.

Non-goals: new web/research presets; confining reads; Windows sandboxing; controlling the calling
harness's own permissions. Anti-goals: claiming confinement we don't have; a project file able to
weaken the sandbox; a calling agent able to pick `unsandboxed` when the user hasn't allowed it.

## Approaches considered

1. **opencode-sandbox plugin, permissive, on our private server; allowlist opt-in; unsandboxed only on servers the user runs (picked).**
   Real OS confinement on macOS/Linux with no code of ours; Windows gains it when the plugin does.
2. opencode permission rules as a sandbox: rejected, q8 shows they don't confine.
3. Our own bubblewrap wrapper: rejected by the user, Linux-only.

## Design

### Server ownership (decided 2026-12-08)

Subharness enforces modes only on **its own private server**. A shared server (the user's own
`opencode serve`/service) or a URL server is the user's: subharness uses it exactly as configured, adds no
plugin and promises no confinement.

### Parameters (`agent` tool, every native shape that maps to it)

| Parameter | Values | Meaning |
|---|---|---|
| `role` | `reader` (default) / `editor` | which injected agent runs |
| `worktree` | `true` / `false`; required when `role: editor`, ignored for readers | `true`: new worktree on a new `subharness/...` branch in `<repo>/.subharness/worktrees/<id>`. `false`: the editor works in `cwd`. |
| `shell` | see "Shell modes"; ignored for readers | the editor's shell |

- Missing `worktree` on an editor is an error naming both values. Native isolation fields map: `"worktree"`
  → `role: editor, worktree: true`; Grok's `isolation: "none"` and any shape's "no isolation" stay
  `role: reader` (never silently widened to an editor in `cwd`).
- Editors may commit in both worktree modes (`git add`, `git commit`; no push, no edits to `.git` internals,
  `.opencode/` or `opencode.json(c)`). The coordinator tells an agent not to commit when it shouldn't.
  Committing needs a shell: `shell: none` means no commits (documented).
- `worktree: false` in a non-git folder is allowed (no commits); `true` there is an error as now. The
  broad-directory check applies to editors' `cwd`. Symlinks pointing outside stay refused.
- The task record stores `role`, `worktree` and `shell`; resume reuses them and re-checks
  `SUBHARNESS_SHELL_MODES`.

### Shell modes

| Mode | Private server | Shared/URL server |
|---|---|---|
| `none` | shell denied | shell denied |
| `sandbox` (private default) | shell allowed, wrapped by `opencode-sandbox` | error: "not our server, sandbox can't be added; use it as configured" |
| `allowlist` | only `SUBHARNESS_SHELL_ALLOW` patterns; still inside the sandbox | only those patterns, as the server is configured |
| `unsandboxed` | error: private server is always sandboxed | shell allowed, as the server is configured |

- Default when `shell` is omitted: `sandbox` on the private server, `none` on shared/URL servers (the
  result carries one line saying why).
- `SUBHARNESS_SHELL_MODES` (comma list; default `none,sandbox,allowlist`) caps what a call may request;
  outside it is an error naming the setting. `unsandboxed` needs adding there explicitly.
- `allowlist` with empty `SUBHARNESS_SHELL_ALLOW` is an error.
- Mode rules are session-level permissions laid over the editor agent (existing mechanism).
- `SUBHARNESS_EDITOR_SHELL` is removed; if set, `config` and errors point at `SUBHARNESS_SHELL_MODES`/`shell`.

### Sandbox plugin in the private server

- Injected config gains the plugin (key `plugin` vs `plugins` confirmed by spike), unpinned (the user's
  call; the repo's npx-pinning rule covers our own launch commands, noted as an exception), merged with
  plugins from the user's `OPENCODE_CONFIG_CONTENT`.
- Server env sets `OPENCODE_SANDBOX_CONFIG_PATH` to a file subharness writes in its state folder
  (`"mode": "permissive"`), so a project's `.opencode/sandbox.json` is never read and a bad file fails
  closed. q9: `allowWrite` must list `"."` plus, for each worktree task, `<common>/worktrees/<id>`,
  `<common>/objects`, `<common>/refs/heads/subharness`, `<common>/logs` (otherwise worktree commits fail);
  the plugin re-reads the file per newly opened directory, so subharness rewrites it (serialized) before a
  new worktree's first session. User overrides: `~/.config/subharness/sandbox.json`, shallow-merged
  per top-level key (arrays replaced); `mode` as the user sets it.
- **Wider sandbox settings** (more write paths, network hosts) are the way to "open up" the private
  server; it is never unsandboxed. If the spike shows the plugin reads its config only at startup, these
  are server-wide: a change marks a restart as pending in `config`, and subharness restarts the private
  server only when no task runs on it. If the plugin re-reads per command, a per-call wider option may
  follow (separate design).
- Readers' shells are unchanged (allowlisted read-only commands), also under the sandbox.

### Sandbox status

`config` reports one of: active (macOS, or Linux with `socat` on PATH and `bwrap` passing `bwrap --ro-bind / / --dev /dev --proc /proc -- true`),
unavailable (why: no `bwrap`, no `socat`, AppArmor userns restriction, Windows), or not loaded (shared/URL server).
In permissive mode an unavailable sandbox means `sandbox` runs unconfined: the `agent` result for such a task
carries one line saying so.

### Reader fixes for SDD review

- Shell: allow `git diff` and `git log` with revision ranges (`A..B`, `A...B`) and `--stat`, `-U<n>`.
- Read tool: allow dot folders inside the project (`.superpowers/`, `.github/`, ...). Still denied: `.git/`
  internals, `.env*`, `.opencode/`, and the existing secret-file list.
- Shell dot-argument ban stays (q8: arguments can't be confined) except for the git forms above.

### `subharness-setup` skill

`skills/subharness-setup/SKILL.md`: a checklist an agent runs (and a user can read), reporting each item
as ok / missing with the exact command to fix it, per OS:
opencode on PATH (or `SUBHARNESS_OPENCODE_BIN`) and version; Node ≥ 22.18; `bwrap` installed and working
(Linux), with the Ubuntu 24.04+ AppArmor steps; macOS `sandbox-exec` present; Windows: sandbox not available;
npm registry reachable for the plugin's first install; provider keys (points at the `config` tool and `auth login`);
the plugin's cached install after the first start. It never installs anything itself without the user asking.

### Docs

README: the two parameters and the default. REFERENCE.md: shell modes, settings, sandbox status, and a
"best effort" section: reads aren't confined, the shell inherits the provider keys the private server is given,
Windows isn't sandboxed, permissive mode falls back silently except for the reported line, and the calling
harness's permissions are out of reach (our agents deny opencode's `subagent` and `execute`).

## Spikes before code (builder)

1. With the plugin loaded (permissive, Linux with working bwrap): an editor in `<repo>/.subharness/worktrees/<id>`
   can `git commit`; one in `cwd` (`worktree: false`) can commit; an outside write fails.
2. Whether `OPENCODE_SANDBOX_CONFIG` / sandbox settings take effect without restarting opencode
   (per command, per session, or only at startup).
3. The config key (`plugin` or `plugins`), and that the plugin installs into the private server's cache folder and loads with our injected config.

## Left to the builder

Exact rule lists for git ranges and dot folders; how each native shape spells `worktree`/`shell`; tests per
mode and per refusal; skill wording.
