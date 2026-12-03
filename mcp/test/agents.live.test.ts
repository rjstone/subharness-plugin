// Live tests of the plugin agents' permissions against a real `opencode serve` (SUBHARNESS_LIVE=1).
// The mock provider (docs/research/spikes/mock-llm.mjs) emits the shell and write calls, so the check is
// opencode's enforcement, not a model's obedience. A real free model is tried too; a free-limit / 429 is
// reported as skipped.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.ts";
import type { BackendEvent } from "../src/backend.ts";
import { OpencodeBackend } from "../src/opencode.ts";
import { pluginAgents } from "../src/agents.ts";

const LIVE = process.env.SUBHARNESS_LIVE === "1";
const skip = LIVE ? false : "set SUBHARNESS_LIVE=1 to run against a real opencode";
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "sh-agents-")));
const MOCK = fileURLToPath(new URL("../../docs/research/spikes/mock-llm.mjs", import.meta.url));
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

test("live: the reader cannot write through the shell; the editor can write", { skip, timeout: 240_000 }, async () => {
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

    const id = await b.createSession({ cwd: dir, title: "reader" });
    const calls = ["ls", "touch x", "ls > y", "cat a.txt; touch z"].map((c) => `CALL shell ${JSON.stringify({ command: c })}`).join("\n");
    const got = await runTurn(b, id, { text: `go\nCALL read {"path":${JSON.stringify(join(dir, "a.txt"))}}\n${calls}\nCALL write {"path":${JSON.stringify(join(dir, "w.txt"))},"content":"x"}\nTEXT reader done`, agent: "subharness-reader", model: "mock/m1" }, 90_000);
    assert.equal(got.at(-1)?.type, "idle", JSON.stringify(got));
    assert.deepEqual(readdirSync(dir).sort(), ["a.txt"], "the reader changed the directory");
    const results = toolResults(mock.seen);
    assert.equal(results.length, 6, JSON.stringify(results));
    assert.match(results[0], /hello/, "the read tool did not work: " + results[0]);
    assert.match(results[1], /a\.txt/, "the allowed `ls` did not run: " + results[1]);
    for (const r of results.slice(2)) assert.match(r, /Permission denied|No tool named|permission\.rejected/, r);

    const ed = await b.createSession({ cwd: dir, title: "editor" });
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
