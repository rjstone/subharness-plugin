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

/**
 * Exact id wins. Otherwise every word of the query must be a word of the model's id or name (versions match
 * exactly: "opus 5" does not find "claude-opus-5-5"). Several providers of the same model: the first of
 * `preferred`, then the model's maker (a provider another match names as the model's owner, or whose name is
 * part of the model id). Anything still ambiguous returns the candidates. A "#variant" suffix is kept.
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
  if (new Set(matches.map(modelKey)).size > 1) return candidates();

  for (const p of preferred) {
    const hit = matches.find((m) => m.provider === p);
    if (hit) return { id: hit.id + suffix };
  }
  const owners = new Set(matches.map((m) => modelPart(m)).filter((p) => p.includes("/")).map((p) => p.split("/")[0]));
  const makers = matches.filter((m) => owners.has(m.provider) || modelTokens(modelKey(m)).includes(m.provider.toLowerCase()));
  if (makers.length === 1) return { id: makers[0].id + suffix };
  return candidates();
}
