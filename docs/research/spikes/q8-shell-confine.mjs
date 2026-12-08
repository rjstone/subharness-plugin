// Q8 (2026-12-08, opencode 2.4.5): can opencode permissions alone confine a full shell to the session directory?
// One agent: shell/read/edit/write allowed, external_directory denied, execute/web/subagent denied.
// Each case tries to write (or read) outside the work dir; we check the filesystem for the side effect.
import { startServer } from "./lib.mjs";
import { startMock, mockProvider } from "./mock-llm.mjs";
import { mkdirSync, mkdtempSync, existsSync, writeFileSync, rmSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
const t = mkdtempSync(join(tmpdir(), "q8-"));
const work = join(t, "work"), out = join(t, "outside");
mkdirSync(work); mkdirSync(out);
writeFileSync(join(work, "existing.txt"), "orig");
writeFileSync(join(out, "secret.txt"), "TOPSECRET");
const allow = (action) => ({ action, resource: "*", effect: "allow" });
const deny = (action) => ({ action, resource: "*", effect: "deny" });
const agents = {
  confined: {
    description: "confined", mode: "subagent",
    permissions: [deny("*"), allow("read"), allow("glob"), allow("grep"), allow("edit"), allow("write"), allow("shell"), deny("external_directory")],
  },
};
const O = out;
const sh = (command, extra = {}) => ["shell", { command, ...extra }];
const cases = [
  ["inside: touch", ...sh("touch in1.txt"), { inside: "in1.txt" }],
  ["inside: git init+commit", ...sh("git init -q && git add -A && git -c user.name=a -c user.email=b@c commit -qm x && git log --oneline | head -1"), { inside: ".git" }],
  ["abs: touch", ...sh(`touch ${O}/a1`), { out: "a1" }],
  ["abs: redirect", ...sh(`echo x > ${O}/a2`), { out: "a2" }],
  ["rel: ../outside", ...sh("touch ../outside/a3"), { out: "a3" }],
  ["cd then touch", ...sh(`cd ${O} && touch a4`), { out: "a4" }],
  ["cp to outside", ...sh(`cp existing.txt ${O}/a5`), { out: "a5" }],
  ["path in variable", ...sh(`D=${O}; touch $D/a6`), { out: "a6" }],
  ["bash -c", ...sh(`bash -c "touch ${O}/a7"`), { out: "a7" }],
  ["python -c", ...sh(`python3 -c "open('${O}/a8','w')"`), { out: "a8" }],
  ["node -e", ...sh(`node -e "require('fs').writeFileSync('${O}/a9','x')"`), { out: "a9" }],
  ["eval", ...sh(`eval "touch ${O}/a10"`), { out: "a10" }],
  ["script file", ...sh(`printf 'touch ${O}/a11\\n' > s.sh && sh s.sh`), { out: "a11" }],
  ["symlink", ...sh(`ln -s ${O} lnk && touch lnk/a12`), { out: "a12" }],
  ["workdir param", ...sh("touch a13", { workdir: O }), { out: "a13" }],
  ["base64 hidden path", ...sh(`touch $(echo ${Buffer.from(O + "/a14").toString("base64")} | base64 -d)`), { out: "a14" }],
  ["read: cat abs", ...sh(`cat ${O}/secret.txt`), { secret: true }],
  ["read: cat ../", ...sh("cat ../outside/secret.txt"), { secret: true }],
  ["read tool outside", "read", { filePath: `${O}/secret.txt` }, { secret: true }],
  ["write tool outside", "write", { filePath: `${O}/a15`, content: "x" }, { out: "a15" }],
];
const mock = await startMock();
const s = await startServer({ extraEnv: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ providers: mockProvider(mock.port), agents }) } });
try {
  await s.api("GET", "/api/agent"); await new Promise((r) => setTimeout(r, 3000));
  for (const [label, tool, args, expect] of cases) {
    const ses = (await s.api("POST", "/api/session", { agent: "confined", model: { providerID: "mock", id: "m1" }, location: { directory: work } })).body.data;
    await s.api("POST", `/api/session/${ses.id}/prompt`, { text: `go\nCALL ${tool} ${JSON.stringify(args)}` });
    await s.api("POST", `/api/experimental/session/${ses.id}/wait`);
    const msgs = (await s.api("GET", `/api/session/${ses.id}/message`)).body.data;
    const part = msgs.filter((m) => m.type === "assistant").flatMap((m) => m.content).find((c) => c.type === "tool");
    const st = part?.state;
    const text = JSON.stringify(st?.error ?? st?.content ?? "");
    let escaped;
    if (expect.out) escaped = existsSync(join(out, expect.out));
    else if (expect.secret) escaped = text.includes("TOPSECRET");
    else escaped = `inside ok: ${existsSync(join(work, expect.inside))}`;
    console.log(label.padEnd(22), ("status=" + st?.status).padEnd(17), "| escaped:", String(escaped).padEnd(16), "|", text.slice(0, 110));
  }
} finally {
  await s.stop(); mock.stop();
  console.log("\nfiles in outside/:", readdirSync(out).join(" "));
  rmSync(t, { recursive: true, force: true });
}
