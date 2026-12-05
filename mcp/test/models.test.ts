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

const GLM: ModelInfo[] = [
  m("cline-pass/cline-pass/glm-5.3-flash", "GLM 5.3 Flash"), m("console-hugging-face/zai-org/GLM-5.3-Flash", "GLM 5.3 Flash"),
  m("opencode-go/glm-5.3-flash", "GLM 5.3 Flash"), m("openrouter/z-ai/glm-5.3-flash", "GLM 5.3 Flash"),
  m("openrouter/z-ai/glm-5.3-flash:tee", "GLM 5.3 Flash (TEE)"), m("openrouter/z-ai/glm-5.3-flashx", "GLM 5.3 FlashX"),
];

test("resolveModel: a trailing :tag and case do not make a different model; the preferred provider wins", () => {
  assert.deepEqual(resolveModel("glm 5.3 flash", GLM, ["opencode-go"]), { id: "opencode-go/glm-5.3-flash" });
});

test("resolveModel: within the chosen provider the plain id beats its :tag variant", () => {
  assert.deepEqual(resolveModel("glm 5.3 flash", GLM, ["openrouter"]), { id: "openrouter/z-ai/glm-5.3-flash" });
});

test("resolveModel: a provider with only the :tag variant still wins when preferred", () => {
  const ms = [m("a/glm-5.3-flash", "GLM 5.3 Flash"), m("b/z/glm-5.3-flash:free", "GLM 5.3 Flash (free)")];
  assert.deepEqual(resolveModel("glm 5.3 flash", ms, ["b"]), { id: "b/z/glm-5.3-flash:free" });
});

test("resolveModel: naming the variant word picks the variant", () => {
  assert.deepEqual(resolveModel("glm 5.3 flash tee", GLM, []), { id: "openrouter/z-ai/glm-5.3-flash:tee" });
});

test("resolveModel: other id differences stay ambiguous (-it, a google. prefix)", () => {
  const ms = [m("amazon-bedrock/google.gemma-4-31b", "Gemma 4 31B"), m("openrouter/google/gemma-4-31b-it", "Gemma 4 31B"),
    m("openrouter/google/gemma-4-31b-it:free", "Gemma 4 31B (free)")];
  assert.ok("candidates" in resolveModel("gemma 4 31b", ms, ["openrouter"]));
});

test("resolveModel: only a trailing :tag of the last segment is dropped", () => {
  const ms = [m("a/x:y/foo-1", "Foo 1"), m("b/x/foo-1:y", "Foo 1")];
  assert.deepEqual(resolveModel("foo 1", ms, ["b"]), { id: "b/x/foo-1:y" });
  assert.deepEqual(resolveModel("foo 1", ms, ["a"]), { id: "a/x:y/foo-1" });
});

test("resolveModel: different models of one provider stay ambiguous, preferred or not", () => {
  const ms = [m("openrouter/a/foo-1", "Foo 1"), m("openrouter/b/foo-1", "Foo 1"), m("x/openrouter/foo-1", "Foo 1")];
  assert.ok("candidates" in resolveModel("foo 1", ms, []));
  assert.ok("candidates" in resolveModel("foo 1", ms, ["openrouter"]));
});

test("resolveModel: a numeric-start tag (size, version) is part of the model name", () => {
  const sizes = [m("a/llama3:8b", "Llama 3"), m("b/llama3:70b", "Llama 3")];
  assert.ok("candidates" in resolveModel("llama3", sizes, ["a"]));
  const qwen = [m("ollama/qwen3:8b", "Qwen 3"), m("ollama/qwen3:32b", "Qwen 3"), m("openrouter/qwen/qwen3", "Qwen 3")];
  assert.ok("candidates" in resolveModel("qwen3", qwen, ["openrouter"]));
  assert.deepEqual(resolveModel("qwen3 8b", qwen, ["openrouter"]), { id: "ollama/qwen3:8b" });
  const plain = [m("ollama/llama3:8b", "Llama 3"), m("ollama/llama3", "Llama 3"), m("other/llama3", "Llama 3")];
  assert.ok("candidates" in resolveModel("llama3", plain, ["ollama"]));
});

test("resolveModel: different versions of one family stay ambiguous even with a preferred provider", () => {
  const ms = [m("opencode-go/deepseek-v4.1-flash", "DeepSeek V4.1 Flash"), m("opencode-go/deepseek-v4-flash", "DeepSeek V4 Flash")];
  assert.ok("candidates" in resolveModel("deepseek flash", ms, ["opencode-go"]));
});
