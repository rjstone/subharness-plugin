import { test } from "node:test";
import assert from "node:assert/strict";
import { modelTokens, resolveModel } from "../src/models.ts";
import type { ModelInfo } from "../src/backend.ts";

const m = (id: string, name: string): ModelInfo => ({ id, provider: id.split("/")[0], name, free: false, variants: [] });

const MODELS: ModelInfo[] = [
  m("anthropic/claude-opus-5-5", "Claude Opus 5.5"),
  m("openrouter/anthropic/claude-opus-5-5", "Claude Opus 5.5"),
  m("anthropic/claude-opus-5", "Claude Opus 5"),
  m("anthropic/claude-sonnet-5-5", "Claude Sonnet 5.5"),
  m("moonshot/kimi-k3", "Kimi K3"),
  m("opencode/kimi-k3", "Kimi K3"),
  m("zen/kimi-k3", "Kimi K3"),
];

test("modelTokens joins version digits and keeps dates apart", () => {
  assert.deepEqual(modelTokens("claude-opus-5-5"), ["claude", "opus", "5.5"]);
  assert.deepEqual(modelTokens("Opus 5.5"), ["opus", "5.5"]);
  assert.deepEqual(modelTokens("claude-sonnet-4-5-20250929"), ["claude", "sonnet", "4.5", "20250929"]);
});

test("resolveModel: exact id wins", () => {
  assert.deepEqual(resolveModel("anthropic/claude-opus-5", MODELS, []), { id: "anthropic/claude-opus-5" });
});

test("resolveModel: loose words find the model, dashes and dots equal, maker's provider first", () => {
  assert.deepEqual(resolveModel("opus 5.5", MODELS, []), { id: "anthropic/claude-opus-5-5" });
});

test("resolveModel: preferred providers come before the maker", () => {
  assert.deepEqual(resolveModel("opus 5.5", MODELS, ["openrouter"]), { id: "openrouter/anthropic/claude-opus-5-5" });
});

test("resolveModel: versions must match exactly", () => {
  assert.deepEqual(resolveModel("opus 5", MODELS, []), { id: "anthropic/claude-opus-5" });
});

test("resolveModel: ambiguous gives candidates", () => {
  const r = resolveModel("claude 5.5", MODELS, []);
  assert.ok("candidates" in r);
  assert.ok(r.candidates.includes("anthropic/claude-opus-5-5"));
  assert.ok(r.candidates.includes("anthropic/claude-sonnet-5-5"));
  const k = resolveModel("kimi k3", MODELS, []); // three providers, no maker known
  assert.ok("candidates" in k && k.candidates.length === 3);
  assert.deepEqual(resolveModel("kimi k3", MODELS, ["zen"]), { id: "zen/kimi-k3" });
});

test("resolveModel: unknown gives none", () => {
  assert.deepEqual(resolveModel("gemini 9", MODELS, []), { none: true });
  assert.deepEqual(resolveModel("  ", MODELS, []), { none: true });
});

test("resolveModel: #variant is preserved", () => {
  assert.deepEqual(resolveModel("opus 5.5#high", MODELS, []), { id: "anthropic/claude-opus-5-5#high" });
  assert.deepEqual(resolveModel("anthropic/claude-opus-5#high", MODELS, []), { id: "anthropic/claude-opus-5#high" });
});
