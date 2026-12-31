import type { TierGroup } from "./fallback-policy";

/**
 * The tiers a person has before they edit any: what a computer writes for a
 * person it has never seeded, and what the Model routing page shows, and saves
 * with the first change, for an environment with no saved policy. One copy, so
 * the page never shows or saves other tiers than the computers already use.
 *
 * Every row is a model PATTERN (`modelMatchesPattern`), never a model id: a new
 * version shipped under the same word needs no change here. The rows name
 * harnesses directly because the words are each vendor's own names.
 *
 * `traycer` is not here: it bills credits, and routing runs on its own.
 *
 * An effort a matched model does not offer is dropped when the model is
 * resolved.
 */
const SEEDED_TIER_GROUPS: readonly TierGroup[] = [
  {
    id: "frontier",
    candidates: [
      { harnessId: "claude", modelFamily: "*fable*", reasoningEffort: "high" },
      { harnessId: "codex", modelFamily: "*astra*", reasoningEffort: "high" },
    ],
  },
  {
    id: "flagship",
    candidates: [
      { harnessId: "claude", modelFamily: "*opus*", reasoningEffort: "high" },
      { harnessId: "codex", modelFamily: "*sol*", reasoningEffort: "high" },
      {
        harnessId: "antigravity",
        modelFamily: "*gemini*",
        reasoningEffort: "high",
      },
      { harnessId: "grok", modelFamily: "*grok*", reasoningEffort: null },
    ],
  },
  {
    id: "standard",
    candidates: [
      { harnessId: "claude", modelFamily: "*sonnet*", reasoningEffort: null },
      { harnessId: "codex", modelFamily: "*terra*", reasoningEffort: "medium" },
    ],
  },
];

/** The tier a model in no tier routes to, seeded beside the tiers. */
export const SEEDED_DEFAULT_TIER_GROUP_ID = "flagship";

/** Fresh objects on every call, so no caller can change the next one's seed. */
export function buildSeededFallbackTierGroups(): TierGroup[] {
  return SEEDED_TIER_GROUPS.map((group) => ({
    id: group.id,
    candidates: group.candidates.map((candidate) => ({ ...candidate })),
  }));
}
