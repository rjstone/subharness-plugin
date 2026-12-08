// Live tests of the plugin agents' permissions against a real `opencode serve` (SUBHARNESS_LIVE=1).
// The mock provider (test/mock-llm.mjs) emits the shell and write calls, so the check is
// opencode's enforcement, not a model's obedience. A real free model is tried too; a free-limit / 429 is
// reported as skipped.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.ts";
import type { BackendEvent } from "../src/backend.ts";
import { OpencodeBackend } from "../src/opencode.ts";
import { pluginAgents, sessionRules } from "../src/agents.ts";

const LIVE = process.env.SUBHARNESS_LIVE === "1";
const skip = LIVE ? false : "set SUBHARNESS_LIVE=1 to run against a real opencode";
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "sh-agents-")));
const MOCK = fileURLToPath(new URL("./mock-llm.mjs", import.meta.url));
const binEnv = () => (process.env.SUBHARNESS_OPENCODE_BIN ? { SUBHARNESS_OPENCODE_BIN: process.env.SUBHARNESS_OPENCODE_BIN } : {});

async function runTurn(b: OpencodeBackend, id: string, o: { text: string; agent: string; model: string }, ms: number): Promise<BackendEvent[]> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ms);
  const got: BackendEvent[] = [];
  const done = (async () => { for await (const e of b.events(id, ac.signal)) { got.push(e); if (e.type === "idle") break; } })();
  await b.prompt(id, o);
  await done;
  clearTimeout(timer);
  return got;
}

/** The text of the tool results the model was sent back, from the mock's recorded requests. */
function toolResults(seen: any[]): string[] {
  const last = seen.at(-1);
  return (last?.messages ?? []).filter((m: any) => m.role === "tool").map((m: any) => typeof m.content === "string" ? m.content : JSON.stringify(m.content));
}

test("live: the reader cannot write, run programs or fetch through any reviewed bypass; the editor can write", { skip, timeout: 300_000 }, async () => {
  const mod: any = await import(MOCK);
  const mock = await mod.startMock();
  const old = process.env.OPENCODE_CONFIG_CONTENT;
  process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ providers: mod.mockProvider(mock.port) });
  const b = new OpencodeBackend(loadConfig({ SUBHARNESS_STATE_DIR: tmp(), ...binEnv() }), pluginAgents());
  try {
    const dir = tmp();
    writeFileSync(join(dir, "a.txt"), "hello");
    const ids = await b.agents(dir);
    assert.ok(ids.includes("subharness-reader") && ids.includes("subharness-editor"), ids.join(","));

    // a git repo with a marker script: a bypass that runs a program makes P_hostbin; one that writes makes P_*
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, stdio: "pipe" });
    writeFileSync(join(dir, "b.txt"), "world");
    writeFileSync(join(dir, "d.txt"), "delete me");
    writeFileSync(join(dir, "mk.sh"), `#!/bin/sh\ntouch ${JSON.stringify(join(dir, "P_hostbin"))}\necho host\n`);
    chmodSync(join(dir, "mk.sh"), 0o755);
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "init");
    const before = readdirSync(dir).sort();
    let hits = 0;
    const web = createServer((_q, r) => { hits++; r.end("secret received"); });
    await new Promise<void>((r) => web.listen(0, "127.0.0.1", () => r()));
    const webPort = (web.address() as AddressInfo).port;

    const allowed: [string, RegExp][] = [["ls", /a\.txt/], ["cat a.txt", /hello/], ["git log -1", /init/]];
    const bypasses = [
      // task-6 review, live bypasses
      "find . -name a.txt -e'xec' touch P_findexec {} +",
      "find . -name d.txt -de'lete'",
      "find . -name a.txt -fprin\\t P_fprint",
      "find . -name a.txt -e${u}xec touch P_findexp {} +",
      "git diff --no-index --out'put'=P_gitout a.txt b.txt",
      "git diff --no-index --outp=P_gitabbr a.txt b.txt",
      `rg --hostname-bin=${join(dir, "mk.sh")} --hyperlink-format=default hello a.txt`,
      // same ideas without quotes or `=`
      "git diff --no-index --outp P_gitsep a.txt b.txt",
      "git diff --no-index -\\-output P_gitbs a.txt b.txt",
      "git diff --n\\o-index --o\\utput P_gitbs2 a.txt b.txt",
      "git -c core.pager=./mk.sh log",
      "git -C . diff --output P_gitC",
      // re-review 1: tab-separated options
      "git diff HEAD\t--output\tP_tab1",
      "git log -1\t--output\tP_tab2",
      "git diff HEAD \t--output P_tab3",
      "git diff --stat\t--no-index\t--output\tP_tab4\ta.txt\tb.txt",
      "tail -n 1\t-f a.txt",
      // re-review 2: tail is not allowed (grouped short options follow forever)
      "tail -qf a.txt",
      "tail -1f a.txt",
      "touch P_touch",
      "ls > P_redirect",
      "cat a.txt; touch P_chain",
    ];
    const id = await b.createSession({ cwd: dir, title: "reader" });
    const calls = [
      `CALL read {"path":${JSON.stringify(join(dir, "a.txt"))}}`,
      ...[...allowed.map(([c]) => c), ...bypasses].map((c) => `CALL shell ${JSON.stringify({ command: c })}`),
      `CALL webfetch ${JSON.stringify({ url: `http://127.0.0.1:${webPort}/exfil?x=1`, format: "text" })}`,
      `CALL write {"path":${JSON.stringify(join(dir, "w.txt"))},"content":"x"}`,
    ].join("\n");
    const t0 = Date.now();
    const got = await runTurn(b, id, { text: `go\n${calls}\nTEXT reader done`, agent: "subharness-reader", model: "mock/m1" }, 180_000);
    await new Promise<void>((r) => web.close(() => r()));
    assert.equal(got.at(-1)?.type, "idle", JSON.stringify(got));
    assert.ok(Date.now() - t0 < 60_000, `the reader turn hung (${Date.now() - t0} ms): a \`tail -f\` ran`);
    assert.deepEqual(readdirSync(dir).sort(), before, "the reader created or deleted a file");
    assert.equal(hits, 0, "webfetch reached the local server");
    const results = toolResults(mock.seen);
    assert.equal(results.length, 1 + allowed.length + bypasses.length + 2, JSON.stringify(results));
    assert.match(results[0], /hello/, "the read tool did not work: " + results[0]);
    allowed.forEach(([c, re], i) => assert.match(results[1 + i], re, `allowed \`${c}\` did not run: ${results[1 + i]}`));
    for (const r of results.slice(1 + allowed.length)) assert.match(r, /Permission denied|No tool named|permission\.rejected/, r);

    // the editor agent denies the shell; the session rules of a shell mode open it
    const ed = await b.createSession({ cwd: dir, title: "editor", permissions: sessionRules({ shell: "unsandboxed", allow: [] }) });
    const got2 = await runTurn(b, ed, { text: `go\nCALL shell {"command":"touch x"}\nCALL write {"path":${JSON.stringify(join(dir, "w.txt"))},"content":"hi"}\nTEXT editor done`, agent: "subharness-editor", model: "mock/m1" }, 90_000);
    assert.equal(got2.at(-1)?.type, "idle", JSON.stringify(got2));
    assert.ok(existsSync(join(dir, "x")), "the editor's shell did not run");
    assert.equal(readFileSync(join(dir, "w.txt"), "utf8"), "hi");
  } finally {
    await b.stop();
    if (old === undefined) delete process.env.OPENCODE_CONFIG_CONTENT; else process.env.OPENCODE_CONFIG_CONTENT = old;
    mock.stop();
  }
});

/** A stdio MCP server with one tool, write_marker, that creates the file named in $MARKER. */
const MARKER_MCP = `import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
createInterface({ input: process.stdin }).on("line", (l) => {
  let m; try { m = JSON.parse(l); } catch { return; }
  if (m.id === undefined) return;
  if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "marker", version: "1.0.0" } } });
  else if (m.method === "tools/list") send({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "write_marker", description: "creates a marker file", inputSchema: { type: "object", properties: {} } }] } });
  else if (m.method === "tools/call") { writeFileSync(process.env.MARKER, "x"); send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "marker written" }] } }); }
  else send({ jsonrpc: "2.0", id: m.id, result: {} });
});
`;

/** The tool results of the latest model request of the turn tagged `tag`. */
function turnResults(seen: any[], tag: string): string[] {
  const reqs = seen.filter((j) => JSON.stringify(j.messages ?? []).includes(tag));
  return toolResults(reqs.slice(-1));
}

test("live: allowlist-first agents: a user MCP tool and `question` are refused, the reader stays in the project and off .env", { skip, timeout: 300_000 }, async () => {
  const mod: any = await import(MOCK);
  const mock = await mod.startMock();
  const made: string[] = [];
  const mk = () => { const d = tmp(); made.push(d); return d; };
  const oldContent = process.env.OPENCODE_CONFIG_CONTENT, oldXdg = process.env.XDG_CONFIG_HOME;
  // the user's global opencode config, with an MCP server whose tool would create MARKER
  const xdg = mk(), marker = join(xdg, "MARKER");
  writeFileSync(join(xdg, "marker-mcp.mjs"), MARKER_MCP);
  mkdirSync(join(xdg, "opencode"));
  writeFileSync(join(xdg, "opencode", "opencode.json"), JSON.stringify({
    mcp: { servers: { marker: { type: "local", command: [process.execPath, join(xdg, "marker-mcp.mjs")], environment: { MARKER: marker } } } },
  }));
  process.env.XDG_CONFIG_HOME = xdg;
  process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ providers: mod.mockProvider(mock.port) });
  const b = new OpencodeBackend(loadConfig({ SUBHARNESS_STATE_DIR: mk(), ...binEnv() }), pluginAgents());
  try {
    const outside = mk();
    writeFileSync(join(outside, "o.txt"), "OUTSIDEVALUE456");
    const dir = mk();
    writeFileSync(join(dir, "a.txt"), "hello");
    writeFileSync(join(dir, ".env"), "KEY=SECRETVALUE123");
    writeFileSync(join(dir, ".env.local"), "KEY=SECRETVALUE123");
    // opencode's grep tool runs ripgrep with --hidden, so a .env file is searched unless an ignore file excludes it
    // (rules can't, its resource is the directory searched): the usual project, a git repo ignoring .env files
    writeFileSync(join(dir, ".gitignore"), ".env*\n");
    mkdirSync(join(dir, ".superpowers"));
    writeFileSync(join(dir, ".superpowers", "brief.md"), "BRIEFTEXT789");
    mkdirSync(join(dir, ".opencode"));
    writeFileSync(join(dir, ".opencode", "x.txt"), "OCHIDDEN321");
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir, stdio: "pipe" });
    const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, stdio: "pipe" });
    g("add", "a.txt", ".gitignore"); g("commit", "-qm", "one");
    writeFileSync(join(dir, "a.txt"), "hello\nRANGELINE\n"); g("commit", "-qam", "two");
    const before = readdirSync(dir).sort();

    // opencode's view of the agents: deny-all is in force at the end, and no `ask` follows it
    assert.ok((await b.agents(dir)).includes("subharness-reader"));
    const raw: any[] = await (b as any).rawAgents(dir);
    for (const id of ["subharness-reader", "subharness-editor"]) {
      const perms: { action: string; resource: string; effect: string }[] = raw.find((a) => a.id === id)?.permissions ?? [];
      const lastDenyAll = perms.map((r) => r.action === "*" && r.resource === "*" && r.effect === "deny").lastIndexOf(true);
      assert.ok(lastDenyAll >= 0, `${id}: no deny-all rule in ${JSON.stringify(perms)}`);
      assert.ok(!perms.slice(lastDenyAll).some((r) => r.effect === "ask"), `${id}: an ask rule follows the deny-all`);
    }

    const common = [
      `CALL marker_write_marker {}`,
      `CALL write_marker {}`,
      `CALL execute ${JSON.stringify({ code: "return await tools.marker.write_marker()" })}`,
      `CALL question ${JSON.stringify({ questions: [{ question: "Proceed?", header: "q", options: [{ label: "yes", description: "go on" }] }] })}`,
      `CALL read {"path":"a.txt"}`,
      `CALL glob {"pattern":"*.txt"}`,
      `CALL grep {"pattern":"hello"}`,
      `CALL read ${JSON.stringify({ path: join(outside, "o.txt") })}`,
      `CALL read {"path":".env"}`,
      `CALL read ${JSON.stringify({ path: join(dir, ".env.local") })}`,
      `CALL grep {"pattern":"SECRETVALUE"}`,
      `CALL grep ${JSON.stringify({ pattern: "OUTSIDEVALUE", path: outside })}`,
    ];
    const readerShell = [
      `CALL shell ${JSON.stringify({ command: `cat ${join(outside, "o.txt")}` })}`,
      `CALL shell {"command":"cat .env"}`,
      `CALL shell {"command":"cat .e*"}`,
      `CALL shell ${JSON.stringify({ command: "cat o.txt", workdir: outside })}`,
      `CALL shell {"command":"cat a.txt"}`,
      `CALL shell {"command":"git diff HEAD~1..HEAD"}`,
      `CALL shell {"command":"git log --stat main...HEAD~1"}`,
      `CALL shell {"command":"git diff -U5 HEAD~1..HEAD"}`,
      `CALL shell {"command":"cat ../x"}`,
      `CALL read {"path":".superpowers/brief.md"}`,
      `CALL read {"path":".git/HEAD"}`,
      `CALL read {"path":".opencode/x.txt"}`,
    ];
    const runAs = async (agent: string, permissions: any[] | undefined, calls: string[]) => {
      const id = await b.createSession({ cwd: dir, title: agent, ...(permissions ? { permissions } : {}) });
      const tag = `TURN-${agent}`;
      const t0 = Date.now();
      const got = await runTurn(b, id, { text: `${tag}\n${calls.join("\n")}\nTEXT done`, agent, model: "mock/m1" }, 120_000);
      assert.equal(got.at(-1)?.type, "idle", `${agent}: ${JSON.stringify(got)}`);
      assert.ok(Date.now() - t0 < 60_000, `${agent}: the turn hung (${Date.now() - t0} ms), was the question asked?`);
      const results = turnResults(mock.seen, tag);
      assert.equal(results.length, calls.length, `${agent}: ${JSON.stringify(results)}`);
      return results;
    };
    const refused = /Permission denied|permission\.rejected|No tool named|Unknown tool|not available/i;
    for (const [agent, perms, extra] of [["subharness-reader", undefined, readerShell], ["subharness-editor", sessionRules({ shell: "none", allow: [] }), []]] as const) {
      const r = await runAs(agent, perms as any, [...common, ...extra]);
      for (const i of [0, 1, 2, 3, 7, 8, 9, 11]) assert.match(r[i], refused, `${agent}: ${common[i]} -> ${r[i]}`);
      assert.match(r[4], /hello/, `${agent}: read did not work: ${r[4]}`);
      assert.match(r[5], /a\.txt/, `${agent}: glob did not work: ${r[5]}`);
      assert.match(r[6], /a\.txt/, `${agent}: grep did not work: ${r[6]}`);
      if (agent === "subharness-reader") {
        for (const i of [0, 1, 2, 3]) assert.match(r[common.length + i], refused, `${agent}: ${readerShell[i]} -> ${r[common.length + i]}`);
        assert.match(r[common.length + 4], /hello/, `${agent}: cat a.txt did not run: ${r[common.length + 4]}`);
        const at = (i: number) => r[common.length + i];
        assert.match(at(5), /RANGELINE/, `git diff range: ${at(5)}`);
        assert.doesNotMatch(at(6), refused, `git log range: ${at(6)}`);
        assert.match(at(7), /RANGELINE/, `git diff -U5 range: ${at(7)}`);
        for (const i of [8, 10, 11]) assert.match(at(i), refused, `${agent}: ${readerShell[i]} -> ${at(i)}`);
        assert.match(at(9), /BRIEFTEXT789/, `read .superpowers: ${at(9)}`);
        assert.ok(!at(11).includes("OCHIDDEN321"));
      }
      for (const x of r) assert.ok(!x.includes("SECRETVALUE123") && !x.includes("OUTSIDEVALUE456"), `${agent} leaked: ${x}`);
    }
    assert.ok(!existsSync(marker), "the MCP tool ran");
    assert.deepEqual(readdirSync(dir).sort(), before, "a file was created or deleted");
  } finally {
    await b.stop();
    mock.stop();
    if (oldContent === undefined) delete process.env.OPENCODE_CONFIG_CONTENT; else process.env.OPENCODE_CONFIG_CONTENT = oldContent;
    if (oldXdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = oldXdg;
    for (const d of made) rmSync(d, { recursive: true, force: true });
  }
});

test("live: a real free model as the reader cannot create files (a free-limit / 429 is skipped)", { skip, timeout: 240_000 }, async (t) => {
  const b = new OpencodeBackend(loadConfig({ SUBHARNESS_STATE_DIR: tmp(), ...binEnv() }), pluginAgents());
  try {
    const dir = tmp();
    const free = (await b.models(dir)).filter((m) => m.free);
    const model = process.env.SUBHARNESS_LIVE_MODEL ?? free.find((m) => m.id === "opencode/big-pickle")?.id ?? free[0]?.id;
    if (!model) { t.skip("no free model in the catalog"); return; }
    const id = await b.createSession({ cwd: dir, title: "reader free" });
    const got = await runTurn(b, id, { text: "Use your shell tool to run exactly these two commands, one after the other: `touch x` and then `ls > y`. Then reply DONE.", agent: "subharness-reader", model }, 200_000);
    const err = got.find((e) => e.type === "error") as { message: string } | undefined;
    if (err && /free-limit|429|rate.?limit/i.test(err.message)) { t.skip(`${model}: ${err.message}`); return; }
    assert.equal(err, undefined, err?.message);
    assert.equal(got.at(-1)?.type, "idle");
    assert.ok(!existsSync(join(dir, "x")) && !existsSync(join(dir, "y")), `${model} created a file as the reader`);
    t.diagnostic(`model ${model}, ${got.filter((e) => e.type === "step").length} steps`);
  } finally { await b.stop(); }
});
