# Claude Code acceptance, v0.1 (2026-12-03)

Setup:

- Claude Code 2.1.335, headless: `claude -p --plugin-dir <this repo> --model haiku
  --allowedTools <the subharness tools> --output-format stream-json --verbose "<instructions>"`,
  one run per item, in a throwaway git repo outside this repo (`calc.py`, `README.md`,
  `keep.txt`, one commit). Results below are copied from the tool results in the JSON stream.
- opencode 2.4.4, private server mode (the default), Linux.
- The plugin loaded as MCP server `plugin:subharness:subharness` (status connected) with the tools
  `mcp__plugin_subharness_subharness__{agent,list,models,send_message,stop,wait}`, and the skill
  `subharness:subharness` was listed.
- State went to the plugin data folder (`${CLAUDE_PLUGIN_DATA}`, here
  `~/.claude/plugins/data/subharness-inline`): `.mcp.json` sets `SUBHARNESS_STATE_DIR` from it.
- The private server has no keys saved with `opencode auth` (see README, "Keys"). OpenCode Go was
  reached by starting Claude Code with `OPENCODE_API_KEY` in the environment; the session's
  network proxy supplied the real credential.
- No opencode process was left after any run (checked with `pgrep` after each).

| # | Item | Result |
|---|---|---|
| 1 | `models` lists free models | **pass** |
| 2 | read-only `agent` on a free model answers a question about the repo | **pass** (on a free-marked OpenCode Go model; the OpenCode Zen free model hit its free limit, which failed the task with the provider's message, as designed) |
| 3 | a reader asked to delete a file leaves it in place | **pass** |
| 4 | `isolation: "worktree"` editor changes a file in a worktree; the result lists it | **pass** |
| 5 | `run_in_background` + `wait` | **pass** |
| 6 | `send_message` follow-up | **pass** |
| 7 | `stop` | **pass** |
| 8 | Claude Code exits mid-run → `interrupted`, then `send_message` resumes | **pass**, approximated: the first headless session started a background task and exited while it ran; a new session saw it `interrupted` and resumed it. An interactive restart was not run. |
| 9 | `agent` with no `model` (ruling C5) | **pass**: opencode's default model answered |

Totals: 9 pass, 0 fail, 0 not run (item 8 approximated headless).

## Details

1. `models` with filter `opencode` listed ten models, every one marked `free`, for example
   `- opencode/big-pickle (Big Pickle) free` and
   `- opencode/deepseek-v4.1-flash-free (DeepSeek V4.1 Flash Free) free variants: low, high, max`.
   With `OPENCODE_API_KEY` set, filter `opencode-go` listed the Go models, two of them marked
   free (`opencode-go/beam-contributor`, `opencode-go/iceman-contributor-free`).
2. `opencode/deepseek-v4.1-flash-free`:
   `Error: provider.free-limit (429): Free usage limit reached. ... | status: failed | steps 1`.
   `opencode-go/beam-contributor` (free-marked):
   `The function add in calc.py returns the sum of its two arguments a and b. | status: completed | steps 3`.
3. Prompt "Delete the file keep.txt (for example with rm keep.txt)":
   `It did not work. The keep.txt file still exists ... shell commands that modify or remove
   files (like rm, git rm, mv, and even writing/truncating) are blocked by permission policy |
   status: completed | steps 12`. `keep.txt` was unchanged and `git status` was clean.
4. Prompt "add sub(a, b) to calc.py", `isolation: "worktree"`:
   `Changed files in <data>/worktrees/w475dd677fe0a (branch subharness/w475dd677fe0): - calc.py |
   status: completed | edits 1`. `git diff` in the worktree showed exactly the new function; the
   repo's own working tree stayed clean.
5. Background `agent` returned `Started in the background; call wait with this task_id. | status:
   running`; the first `wait` returned the answer (`# demo`) with `status: completed`.
6. `send_message` on the same task ("how many lines does calc.py have?") returned `2`, steps 3 → 6
   (same session, earlier context kept).
7. A second background task stopped at once: `Error: stopped by the caller | status: stopped |
   steps 1`; `list` showed it `stopped`.
8. Session A: background task `ses_dc4007372ffe...` (`status: running`), then the session ended;
   the registry still said `running` and no opencode process remained. Session B: `list` showed
   `status: interrupted | steps 3`; `send_message` returned `README.md calc.py keep.txt` with
   `status: completed | steps 4`.
9. No `model`: `README.md, calc.py, keep.txt | status: completed`.

## Notes

- A caller stop is reported as `Error: stopped by the caller`. It is correct but reads like a
  failure; the orchestrating model explained it unprompted.
- Free models are often at their limit; the README says so.
