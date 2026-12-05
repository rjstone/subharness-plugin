// Q7: list models (with a free/paid flag), variants and agents.
import { startServer, loc } from "./lib.mjs";
const s = await startServer();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  // The location's catalogs load in the background after its first request: poll until populated.
  let t0 = Date.now(), models = [];
  while (!models.length && Date.now() - t0 < 30000) { models = (await s.api("GET", "/api/model")).body.data; if (!models.length) await sleep(250); }
  console.log(`GET /api/model empty on the first call, populated after ${Date.now() - t0} ms: ${models.length} models`);
  const isFree = (m) => m.cost.length > 0 && m.cost.every((c) => c.input === 0 && c.output === 0);
  const providers = [...new Set(models.map((m) => m.providerID))];
  console.log("providers in catalog:", providers.join(", "));
  const free = models.filter(isFree);
  console.log(`\nfree (cost[] all zero): ${free.length}`);
  for (const m of free) console.log(`  ${m.providerID}/${m.id}  variants=[${m.variants.map((v) => v.id)}] ctx=${m.limit.context} status=${m.status} enabled=${m.enabled}`);
  const paid = models.find((m) => !isFree(m) && m.cost.length);
  console.log("\nexample paid model cost field:", JSON.stringify({ id: paid.providerID + "/" + paid.id, cost: paid.cost }).slice(0, 400));
  console.log("model keys:", Object.keys(models[0]).join(","));
  console.log("models with empty cost[] (unknown price; treat as 'unknown', not free):", models.filter((m) => m.cost.length === 0).length);
  console.log("types param:", (await s.api("GET", "/api/model", undefined, { query: "types=embedding" })).body.data.length, "embedding models;", "default = chat only");
  console.log("GET /api/model/default ->", JSON.stringify((await s.api("GET", "/api/model/default")).body).slice(0, 200));
  const prov = (await s.api("GET", "/api/provider")).body.data;
  console.log("\nGET /api/provider ->", JSON.stringify(prov.map((p) => ({ id: p.id, activation: p.activation, name: p.name }))));
  const ag = (await s.api("GET", "/api/agent")).body.data;
  console.log("\nGET /api/agent keys:", Object.keys(ag[0]).join(","));
  for (const a of ag) console.log(`  ${a.id.padEnd(11)} mode=${a.mode} hidden=${a.hidden} steps=${a.steps} model=${JSON.stringify(a.model)} | ${String(a.description || "").slice(0, 60)}`);
  console.log("usable as a subagent (mode != primary, not hidden):", ag.filter((a) => a.mode !== "primary" && !a.hidden).map((a) => a.id).join(","));
  console.log("GET /api/agent/{id} ->", (await s.api("GET", "/api/agent/explore")).status);
} finally { await s.stop(); }
