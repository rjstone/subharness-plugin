---
name: subharness-setup
description: Use when setting up subharness on a machine, when the subharness tools fail to start or the config tool's Shell section says the sandbox is unavailable, or before relying on the sandboxed shell for editor subagents - a checklist of what to install and verify per OS (opencode, Node, bwrap and socat, AppArmor, keys).
license: MIT
metadata:
  author: rjstone
  source: https://github.com/rjstone/subharness-plugin
  version: "0.1.1"
---

# subharness-setup

A checklist to verify a machine can run subharness with its OS-sandboxed shell. Run each check,
report every item as **ok** or **missing**, and give the user the fix command for each missing one.
Never install anything unless the user asks you to; show the command and let them decide.

Start by calling the `config` tool: its Shell section reports whether the sandbox is active and,
if not, why. Then work through the items below.

## All systems

1. **opencode** on PATH, or `SUBHARNESS_OPENCODE_BIN` pointing at it. Check: `opencode --version`.
2. **Node >= 22.18**. Check: `node --version`.
3. **npm registry reachable once.** The sandbox plugin (`opencode-sandbox`) is installed from the
   npm registry into the private server's cache on first start. Later starts use the cache.
4. **Provider keys.** Set them with the `config` tool, or run `opencode auth login`. Keys are never
   passed in subagent prompts.

## Linux

5. **`bwrap` and `socat` both installed.** Without `socat` the plugin silently runs unsandboxed in
   permissive mode, so check both: `command -v bwrap socat`. Install (only if asked):
   - apt: `sudo apt install bubblewrap socat`
   - dnf: `sudo dnf install bubblewrap socat`
   - pacman: `sudo pacman -S bubblewrap socat`
6. **bwrap works.** Probe: `bwrap --ro-bind / / --dev /dev --proc /proc -- true`. Exit 0 is ok.
7. **Ubuntu 24.04+ only, if the probe fails** (for example "setting up uid map: Permission denied"):
   AppArmor restricts unprivileged user namespaces. Fix it with the `bwrap-userns-restrict` profile
   (only if asked; background: https://discourse.ubuntu.com/t/understanding-apparmor-user-namespace-restriction/58007):
   ```
   sudo apt update
   sudo apt install apparmor-profiles apparmor-utils
   sudo install -m 0644 /usr/share/apparmor/extra-profiles/bwrap-userns-restrict /etc/apparmor.d/bwrap-userns-restrict
   sudo apparmor_parser -r /etc/apparmor.d/bwrap-userns-restrict
   ```
   If `/etc/apparmor.d/bwrap-userns-restrict` already exists (newer apparmor packages ship it), just
   run the `apparmor_parser` line. Re-run the probe afterwards.

   Last resort, only if asked: this turns off the AppArmor user-namespace restriction for every
   program on the machine, not just bwrap:
   ```
   sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
   echo 'kernel.apparmor_restrict_unprivileged_userns=0' | sudo tee /etc/sysctl.d/60-apparmor-userns.conf
   ```

## macOS

8. **`sandbox-exec`** ships with macOS. Check: `command -v sandbox-exec`. Nothing to install.

## Windows

9. **No OS sandbox.** Permissive mode runs unsandboxed there. Treat editor shells as unconfined and
   prefer `shell: none` or an allowlist.

## After the first start

10. **Plugin cache.** opencode installs `opencode-sandbox` into the private server's cache on first
    start. Check that `opencode/npm/opencode-sandbox@latest` exists under the cache root:
    - Linux and macOS: `ls "${XDG_CACHE_HOME:-$HOME/.cache}/subharness/opencode/npm/"`
    - Windows (PowerShell): `dir "$env:LOCALAPPDATA\subharness\opencode\cache\opencode\npm"`
    - with `SUBHARNESS_STATE_DIR=<dir>`: `<dir>/opencode/cache/opencode/npm/`

    It should list `opencode-sandbox@latest`. If it is missing, the npm registry was not reachable
    (item 3). REFERENCE.md "The sandbox" has the full paths.

## Things to tell the user

- Commit signing that needs a key under `~/.ssh` or `~/.gnupg` fails inside the sandbox, because
  those folders are hidden. Sign outside the sandbox, or turn signing off for agent commits.
- Reads are not confined; the sandbox confines writes and network policy. See the "Best effort"
  section of REFERENCE.md (https://github.com/rjstone/subharness-plugin/blob/main/REFERENCE.md#best-effort) for the limits.
- After fixing anything, call the `config` tool again and confirm its Shell section says the
  sandbox is active.
