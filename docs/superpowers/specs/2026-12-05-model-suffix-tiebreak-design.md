# Loose model names: ignore `:tag` suffixes when breaking ties (design)

## Why

A runtime test found that `SUBHARNESS_PREFERRED_PROVIDERS` does nothing for some loose names.
`"glm 5.3 flash"` matches nine ids across providers; seven end in `glm-5.3-flash` and two
OpenRouter ones in `glm-5.3-flash:tee`. `resolveModel()` (`mcp/src/models.ts`) applies the
preferred providers only when every match has the same final id segment (`modelKey`), so the
`:tee` variant makes the name ambiguous even with `opencode-go` preferred.

## Goals, non-goals, anti-goals

- Goal: variants of one model that differ only by a trailing `:tag` (`:free`, `:tee`, ...) or by
  case and separators count as one model, so the preferred provider (then the maker rule) picks.
- Goal: inside the chosen provider, the plain id beats its `:tag` variants.
- Non-goal: treating `-it`, `google.` prefixes or other id differences as the same model
  (`"gemma 4 31b"` stays ambiguous between Bedrock's `google.gemma-4-31b` and `gemma-4-31b-it`).
- Anti-goal: a vague name (`"deepseek flash"`) resolving to one specific model because the
  preferred provider happens to carry only one of several different models.

## Approaches

- A. Drop a trailing `:tag` when comparing matches; prefer the plain id within a provider.
- B. As A, but compare the words of the ids (`modelTokens`), so case and separators don't count.
- C. Let the preferred provider decide whenever it has exactly one match, whatever the others are.

Picked (the user, 2026-12-05): A with B's word comparison. C was rejected because of the anti-goal.

## Design

As built after review (2026-12-05; the first version below the line was refined by two reviews):

- A **variant tag** is a trailing `:tag` on the last id segment that does not start with a digit
  (`:free`, `:tee`). A tag starting with a digit (`:8b`, `:70b`, `:0`) names a different size or
  version and is part of the model name.
- `sameModelKey(m)`: the last id segment without its variant tag, as its `modelTokens` joined by
  a space. The "all one model" check uses it instead of `modelKey`.
- `baseId(m)`: the whole id without its variant tag. Within one provider (the first preferred
  provider that has matches, or the maker), the matches resolve only when they share one
  `baseId`: the plain id wins, a lone tagged id wins, anything else returns the candidates (it
  does not fall through to the next preferred provider).
- Asking for a variant still works: `"glm 5.3 flash tee"` or `"... free"` match only ids with
  that word, and an exact id always wins.

First version (superseded): "among that provider's matches, take the one without a `:tag`, else
the first". Reviews showed it could pick one of several different models (two vendor paths in one
provider; `llama3:8b` vs `:70b`), against the anti-goal.

## Left to the builder

Tests in `mcp/test/` (the cases above, plus the gemma and deepseek cases staying ambiguous), and
the README line on loose names if its wording needs it.
