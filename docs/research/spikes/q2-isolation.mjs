// Q2: env vars that move a private server's data/state/cache/logs/db, and what that does to config and auth.
import { startServer, FREE_MODEL } from "./lib.mjs";
import { readdirSync, existsSync, statSync, mkdirSync, writeFileSync, copyFileSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
const walk = (d, o = []) => { if (!existsSync(d)) return o; for (const f of readdirSync(d)) { const p = join(d, f); statSync(p).isDirectory() ? walk(p, o) : o.push(p); } return o; };
const rel = (root, list) => list.map((p) => "  " + p.replace(root, "<root>"));
const t = mkdtempSync(join(tmpdir(), "q2-"));
const realDb = join(process.env.HOME, ".local/share/opencode/opencode.db");
const realBefore = existsSync(realDb) ? statSync(realDb).size : 0;

console.log("== 1. which variables move what (opencode debug paths, standalone)");
for (const env of [{}, { XDG_DATA_HOME: t + "/D" }, { XDG_STATE_HOME: t + "/S" }, { XDG_CACHE_HOME: t + "/C" }, { XDG_CONFIG_HOME: t + "/G" }, { OPENCODE_DB: t + "/only.db" }]) {
  const out = execFileSync("opencode", ["debug", "paths"], { env: { ...process.env, ...env }, encoding: "utf8" });
  console.log(JSON.stringify(env), "->", out.split("\n").filter((l) => /^(data|state|cache|config|log|db) /.test(l)).map((l) => l.replace(/\s+/g, " ").replace(t, "<t>")).join(" ; "));
}

console.log("\n== 2. a server with XDG_DATA_HOME+XDG_STATE_HOME+XDG_CACHE_HOME only: where do files go?");
const A = await startServer({ root: t + "/A" });
let credId;
try {
  const ses = await A.api("POST", "/api/session", { model: FREE_MODEL });
  console.log("session create", ses.status);
  const cred = await A.api("POST", "/api/credential", { integrationID: "openai", label: "fake", value: { type: "key", key: "FAKE-NOT-A-REAL-KEY" } });
  console.log("credential create", cred.status); credId = cred.body?.data?.id;
  console.log("files:\n" + rel(A.root, walk(A.root)).join("\n"));
} finally { await A.stop(); }
console.log("real db size unchanged by this server:", (existsSync(realDb) ? statSync(realDb).size : 0) === realBefore, "(a live shared service may still write it)");

console.log("\n== 3. credentials live in opencode.db (under XDG_DATA_HOME)");
const list = async (s) => (await s.api("GET", "/api/credential")).body?.data?.map((c) => c.label + ":" + c.integrationID);
const A2 = await startServer({ root: t + "/A" });   // same data dir restarted
console.log("restart same data dir  ->", JSON.stringify(await list(A2))); await A2.stop();
const B = await startServer({ root: t + "/B" });    // different data dir
console.log("different data dir     ->", JSON.stringify(await list(B))); await B.stop();
mkdirSync(t + "/C/data/opencode", { recursive: true });
for (const f of ["opencode.db", "opencode.db-wal", "opencode.db-shm"]) if (existsSync(t + "/A/data/opencode/" + f)) copyFileSync(t + "/A/data/opencode/" + f, t + "/C/data/opencode/" + f);
const C = await startServer({ root: t + "/C" });
console.log("copied opencode.db     ->", JSON.stringify(await list(C))); await C.stop();

console.log("\n== 4. user config still read when only data/state/cache move (XDG_CONFIG_HOME untouched or pointed at the user's config)");
mkdirSync(t + "/G/opencode", { recursive: true });
writeFileSync(t + "/G/opencode/opencode.json", JSON.stringify({ agents: { "from-user-config": { description: "marker", mode: "subagent", system: "x" } } }));
const D = await startServer({ root: t + "/D", extraEnv: { XDG_CONFIG_HOME: t + "/G" } });
try { await D.api("GET", "/api/agent"); await new Promise((r) => setTimeout(r, 3000)); const ag = (await D.api("GET", "/api/agent")).body.data.map((a) => a.id); console.log("agents:", ag.join(","), "| marker present:", ag.includes("from-user-config"));
  console.log("opencode debug config sources:", execFileSync("opencode", ["--standalone", "debug", "config"], { env: { ...process.env, XDG_CONFIG_HOME: t + "/G" }, encoding: "utf8" }).replace(/\s+/g, " ").replace(t, "<t>")); } finally { await D.stop(); }

console.log("\n== 5. two servers sharing ONE data dir (no isolation between them)");
const shared = t + "/shared";
const S1 = await startServer({ root: shared }); const S2 = await startServer({ root: shared });
try {
  const [a, b] = await Promise.all([S1.api("POST", "/api/session", { model: FREE_MODEL, title: "from-1" }), S2.api("POST", "/api/session", { model: FREE_MODEL, title: "from-2" })]);
  console.log("both start, both create:", a.status, b.status);
  const l1 = (await S1.api("GET", "/api/session")).body?.data?.map((s) => s.title); const l2 = (await S2.api("GET", "/api/session")).body?.data?.map((s) => s.title);
  console.log("server1 sees:", JSON.stringify(l1), " server2 sees:", JSON.stringify(l2));
  console.log("logs mention lock/busy:", /locked|SQLITE_BUSY|busy/i.test(S1.logs.join("") + S2.logs.join("")));
} finally { await S1.stop(); await S2.stop(); }
