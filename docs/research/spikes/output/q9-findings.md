# Q9 findings (2026-12-08, opencode 2.4.5, opencode-sandbox 0.7.1, Linux with bwrap)

Raw runs: `q9-sandbox-plugin-{env,path,gitdirs}.txt` (script `../q9-sandbox-plugin.mjs`).

1. `"plugins": ["opencode-sandbox"]` in `OPENCODE_CONFIG_CONTENT` loads it on v2; npm install goes to the
   private cache (`$XDG_CACHE_HOME/opencode/npm/opencode-sandbox@latest/...`).
2. Linux needs **`socat`** as well as `bwrap`. Without it, permissive mode prints one stderr warning and runs
   **unsandboxed**. The status check and setup skill must check both.
3. With it: outside writes, `.git/hooks`, `.git/config` and other refs are blocked; `~/.ssh` is hidden; `/tmp`
   is writable by default. `OPENCODE_SANDBOX_CONFIG` and `OPENCODE_SANDBOX_CONFIG_PATH` behave alike.
4. Commit from `cwd` works. Commit from a **linked worktree fails** (index lock in `<common>/worktrees/<id>`,
   objects and refs in the main `.git`). Fix that works: `filesystem.allowWrite` = `"."` (setting `allowWrite`
   replaces the default project write area) + `<common>/worktrees/<id>`, `<common>/objects`,
   `<common>/refs/heads/subharness`, `<common>/logs`. Hooks/config/other refs stay blocked.
5. Commit signing that needs a key under `~/.ssh` or `~/.gnupg` fails inside the sandbox (hidden). Document.
6. Config timing (from `dist/v2.js`): `setup` runs once per directory opencode opens. `OPENCODE_SANDBOX_CONFIG`
   (env) is fixed for the process; `OPENCODE_SANDBOX_CONFIG_PATH` is re-read for each newly opened
   directory, and a bad file fails closed. Network policy is per process (README: restart to change).
   So per-worktree `allowWrite` needs the `_PATH` file, rewritten before a new worktree's first session
   (not yet tested live).
7. Project config disabled + per-directory re-read (mode `reread`, raw: `q9-sandbox-plugin-reread.txt`): with
   `OPENCODE_DISABLE_PROJECT_CONFIG=1`, `OPENCODE_CONFIG_PROJECT_DISABLE=1` and the plugin injected via
   `OPENCODE_CONFIG_CONTENT`, the plugin still loads ("loading plugin id=opencode-sandbox" logged per opened
   directory, not at server start). Config via `OPENCODE_SANDBOX_CONFIG_PATH`: file listing t1 paths, t1 commit
   works; `git worktree add` t2, rewrite the file to list t1+t2, session in t2 commits without a server restart;
   a further t1 commit still works; writes outside stay blocked (read-only). Confirms the file is re-read per
   newly opened directory, so one rewrite before a new worktree's first session suffices.
