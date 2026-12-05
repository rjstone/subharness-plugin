// Loose model-name resolution: "opus 5.5" -> "anthropic/claude-opus-5-5", with a preferred-provider order.
import type { ModelInfo } from "./backend.ts";

export type Resolution = { id: string } | { candidates: string[] } | { none: true };

/**
 * Lower-case words of a model id or name. Dashes, dots, slashes and spaces all separate words, and runs of
 * short all-digit words join into one version word, so "5-5", "5.5" and "5 5" are all "5.5". Long digit
 * runs (dates such as 20260101) stay words of their own.
 */
export function modelTokens(s: string): string[] {
  const out: string[] = [];
  let prevVersion = false;
  for (const t of s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)) {
    const version = /^\d{1,5}$/.test(t);
    if (version && prevVersion) out[out.length - 1] += "." + t;
    else out.push(t);
    prevVersion = version;
  }
  return out;
}

const modelPart = (m: ModelInfo) => m.id.slice(m.id.indexOf("/") + 1);
const modelKey = (m: ModelInfo) => modelPart(m).split("/").pop()!.toLowerCase();
// A trailing ":tag" is a variant of the model only when it does not start with a digit (":free", ":tee"); a digit
// start is a size or version (":8b", ":70b", ":1.5b", ":0") and part of the model name.
const TAG_RE = /:[^0-9:/][^:/]*$/;
const hasTag = (m: ModelInfo) => TAG_RE.test(modelKey(m));
/** The model's identity for tie-breaking: the last id segment as words, without a trailing ":tag" (but a size such as ":8b" stays). */
const sameModelKey = (m: ModelInfo) => modelTokens(modelKey(m).replace(TAG_RE, "")).join(" ");
const baseId = (m: ModelInfo) => m.id.toLowerCase().replace(TAG_RE, "");
/**
 * Pick one id among a provider's matches, only when they are versions of one id that differ by a ":tag": the plain
 * id, else the only tagged one. Different ids, or several tags and no plain id (llama3:8b, llama3:70b), are not one choice.
 */
function pickWithin(ms: ModelInfo[]): ModelInfo | undefined {
  if (new Set(ms.map(baseId)).size !== 1) return undefined;
  const plain = ms.find((m) => !hasTag(m));
  if (plain) return plain;
  return new Set(ms.map((m) => m.id)).size === 1 ? ms[0] : undefined;
}

/**
 * Exact id wins. Otherwise every word of the query must be a word of the model's id or name (versions match
 * exactly: "opus 5" does not find "claude-opus-5-5"). Several providers of the same model: the first of
 * `preferred`, then the model's maker (a provider another match names as the model's owner, or whose name is
 * part of the model id). Matches differing only by case, separators or a trailing non-numeric ":tag"
 * (":free", ":tee"; a size such as ":8b" is part of the name) count as one model, and within a provider the
 * plain id beats its ":tag" variants. Anything still ambiguous
 * returns the candidates. A "#variant" suffix is kept.
 */
export function resolveModel(query: string, models: ModelInfo[], preferred: string[]): Resolution {
  const hash = query.indexOf("#");
  const base = (hash >= 0 ? query.slice(0, hash) : query).trim();
  const suffix = hash >= 0 ? query.slice(hash) : "";
  const exact = models.find((m) => m.id === base);
  if (exact) return { id: exact.id + suffix };

  const want = modelTokens(base);
  if (want.length === 0) return { none: true };
  const matches = models.filter((m) => {
    const have = new Set([...modelTokens(m.id), ...modelTokens(m.name)]);
    return want.every((t) => have.has(t));
  });
  if (matches.length === 0) return { none: true };
  if (matches.length === 1) return { id: matches[0].id + suffix };

  const candidates = () => ({ candidates: matches.map((m) => m.id + suffix) });
  if (new Set(matches.map(sameModelKey)).size > 1) return candidates();

  for (const p of preferred) {
    const hits = matches.filter((m) => m.provider === p);
    if (hits.length) {
      const pick = pickWithin(hits);
      return pick ? { id: pick.id + suffix } : candidates();
    }
  }
  const owners = new Set(matches.map((m) => modelPart(m)).filter((p) => p.includes("/")).map((p) => p.split("/")[0]));
  const makers = matches.filter((m) => owners.has(m.provider) || modelTokens(modelKey(m)).includes(m.provider.toLowerCase()));
  const pick = makers.length && new Set(makers.map((m) => m.provider)).size === 1 ? pickWithin(makers) : undefined;
  if (pick) return { id: pick.id + suffix };
  return candidates();
}
