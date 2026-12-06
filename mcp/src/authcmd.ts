// `subharness-mcp auth`: puts keys into the private server's own credential store, from a terminal. Keys are typed
// to (or piped between) opencode processes here and never pass through this code or the agent's context.
// `login`, `logout` and `list` run opencode's own commands against the private server's folders; `import` copies
// credentials from the user's normal opencode store, one `auth export | auth import` pipe per name, with the bytes
// moving directly between the two child processes.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { loadConfig } from "./config.ts";
import type { Config } from "./config.ts";
import { privateServerDirs } from "./opencode.ts";
import { findExecutable } from "./process.ts";
import { join } from "node:path";

type Dirs = Record<string, string>;
export type AuthPlan =
  | { kind: "run"; args: string[]; dirs: Dirs } // login | logout | list
  | { kind: "import"; names: string[] | "all"; dirs: Dirs }
  | { kind: "refuse"; message: string };

const USAGE = [
  "usage: subharness-mcp auth <command>",
  "  login [provider]        add a key to the private server (opencode asks for it)",
  "  logout [provider]       remove a saved key from the private server",
  "  list                    show what the private server has saved",
  "  import <name>... | --all  copy keys from your normal opencode store",
].join("\n");

export function planAuth(argv: string[], env: NodeJS.ProcessEnv): AuthPlan {
  const cfg = loadConfig(env);
  if (cfg.server.kind !== "private") {
    return { kind: "refuse", message: "subharness is not running its own opencode server (SUBHARNESS_SERVER is set), so there is no private store to put keys in. Run `opencode auth login` for the server you use instead." };
  }
  const dirs = privateServerDirs(join(cfg.stateDir, "opencode"));
  const [sub, ...rest] = argv;
  if (sub === "login" || sub === "logout" || sub === "list") return { kind: "run", args: ["auth", sub, "--standalone", ...rest], dirs };
  if (sub === "import") {
    if (rest.length === 1 && rest[0] === "--all") return { kind: "import", names: "all", dirs };
    const names = rest.filter((r) => !r.startsWith("-"));
    if (names.length === 0 || names.length !== rest.length) {
      return { kind: "refuse", message: `name the integrations to copy (for example \`auth import openrouter\`), or pass --all to copy every one.\n${USAGE}` };
    }
    return { kind: "import", names, dirs };
  }
  return { kind: "refuse", message: sub === "export" ? `\`auth export\` is not offered: it prints secrets.\n${USAGE}` : USAGE };
}

/** Runs a child to completion; resolves with its exit code (a signal or spawn error is 1). */
function done(c: ChildProcess): Promise<number> {
  return new Promise((resolve) => {
    c.once("error", () => resolve(1));
    // "exit", not "close": a child whose stdout was handed to another child never emits "close".
    c.once("exit", (code) => resolve(code ?? 1));
  });
}

export async function runAuth(argv: string[], env: NodeJS.ProcessEnv): Promise<number> {
  const plan = planAuth(argv, env);
  if (plan.kind === "refuse") {
    console.error(plan.message);
    return 2;
  }
  const cfg = loadConfig(env);
  const bin = cfg.opencodeBin;
  if (!findExecutable(bin, env)) {
    console.error(`opencode was not found: set SUBHARNESS_OPENCODE_BIN to the path of the opencode binary (now "${bin}")`);
    return 127;
  }
  if (plan.kind === "run") {
    const code = await done(spawn(bin, plan.args, { stdio: "inherit", env: { ...env, ...plan.dirs } }));
    if (code === 0 && plan.args[1] === "login") console.error("Saved. The running subharness server sees it at once; no restart is needed.");
    return code;
  }
  const targets: (string | undefined)[] = plan.names === "all" ? [undefined] : plan.names;
  const copied: string[] = [];
  const copiedNote = () => (copied.length ? ` Already copied before this: ${copied.join(", ")}.` : "");
  for (const target of targets) {
    const label = target ?? "the keys";
    // The export reads the caller's own store (their environment, untouched); the import writes the private one.
    const exp = spawn(bin, ["auth", "export", "--standalone", ...(target ? [target] : [])], { stdio: ["ignore", "pipe", "inherit"], env });
    // The exported bytes go straight from the export child to the import child. Import's own output ("Imported N
    // credentials", on stderr) is read here, and only that line is relayed: nothing else it prints is shown.
    const imp = spawn(bin, ["auth", "import", "--standalone"], { stdio: [exp.stdout!, "pipe", "pipe"], env: { ...env, ...plan.dirs } });
    exp.stdout!.destroy(); // our copy of the pipe; the import child holds its own
    let said = "";
    for (const st of [imp.stdout!, imp.stderr!]) st.on("data", (d) => { said += d; });
    const drained = Promise.all([imp.stdout!, imp.stderr!].map((st) => new Promise<void>((r) => { st.once("close", () => r()); })));
    const [expCode, impCode] = await Promise.all([done(exp), done(imp), drained]).then(([a, b]) => [a, b]);
    const line = said.split("\n").map((l) => l.trim()).find((l) => /^Imported \d+ credential/.test(l));
    if (line) console.error(line);
    if (expCode !== 0) {
      console.error(`could not copy ${label}: opencode's export failed (exit ${expCode}); check the name with \`opencode auth list\`.${copiedNote()}`);
      return expCode;
    }
    if (impCode !== 0) {
      console.error(`could not copy ${label}: opencode's import failed (exit ${impCode}).${copiedNote()}`);
      return impCode;
    }
    const count = line ? /^Imported (\d+) credential/.exec(line) : null;
    if (!count) {
      console.error(`could not confirm that ${label} was copied: opencode did not report how many credentials it imported. Check with \`auth list\`.${copiedNote()}`);
      return 1;
    }
    const skipped = /skipped (\d+) already present/.exec(line ?? "");
    if (Number(count[1]) === 0 && !(skipped && Number(skipped[1]) > 0)) {
      console.error(`nothing was copied for ${label}: your opencode store has no saved credential${target ? ` for "${target}"` : ""} (a key that comes from an environment variable is not a saved credential; use \`auth login\` instead). Check the names with \`opencode auth list\`.${copiedNote()}`);
      return 1;
    }
    copied.push(label);
  }
  console.error(`Copied ${plan.names === "all" ? "every integration" : plan.names.join(", ")} into the private store. The running subharness server sees it at once; no restart is needed.`);
  return 0;
}

/**
 * The command a user should paste in a terminal. It always sets SUBHARNESS_STATE_DIR (the terminal's own defaults can
 * differ from the MCP server's, and then the key would land in another store), and SUBHARNESS_OPENCODE_BIN when it is
 * not the default. On Windows both cmd.exe and PowerShell forms are given: `set` does nothing in PowerShell.
 */
export function authHint(o: { cfg: Config; argv1: string; platform?: NodeJS.Platform; sub?: string }): string {
  const platform = o.platform ?? process.platform;
  const win = platform === "win32";
  const posixQuote = (v: string) => `'${v.replace(/'/g, "'\\''")}'`;
  const pathArg = /^[\w@%+=:,./\\-]+$/.test(o.argv1) ? o.argv1 : win ? `"${o.argv1}"` : posixQuote(o.argv1);
  const base = o.argv1.includes("/_npx/") || o.argv1.includes("\\_npx\\") || /node_modules[\\/]subharness-mcp/.test(o.argv1)
    ? "npx -y subharness-mcp"
    : `node ${pathArg}`;
  const cmd = `${base} auth ${o.sub ?? "login"}`;
  const vars: [string, string][] = [["SUBHARNESS_STATE_DIR", o.cfg.stateDir]];
  if (o.cfg.opencodeBin !== "opencode") vars.push(["SUBHARNESS_OPENCODE_BIN", o.cfg.opencodeBin]);
  if (!win) return `${vars.map(([k, v]) => `${k}=${posixQuote(v)}`).join(" ")} ${cmd}`;
  const cmdExe = `${vars.map(([k, v]) => `set "${k}=${v}"`).join(" && ")} && ${cmd}`;
  const ps = `${vars.map(([k, v]) => `$env:${k}='${v.replace(/'/g, "''")}'`).join("; ")}; ${cmd}`;
  return `${cmdExe}   (cmd.exe)   or   ${ps}   (PowerShell)`;
}
