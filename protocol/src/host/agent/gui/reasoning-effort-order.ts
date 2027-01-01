import type {
  AgentReasoningEffortOption,
  GuiAgentModelOption,
} from "./unary-schemas";
import {
  readableModelMatch,
  resolveModelBySlug,
} from "./model-slug-resolution";

/**
 * Share the picker order with the host judge so the GUI displays the
 * effort the host runs even when a provider lists higher efforts first.
 * Grok, for example, can list Extra High first.
 * Unknown ids follow ranked efforts in their original order.
 */
export function sortReasoningEffortOptions<T extends { readonly id: string }>(
  options: ReadonlyArray<T>,
): T[] {
  return options
    .map((option, index) => ({ option, index }))
    .sort((left, right) => {
      const rankDelta =
        reasoningEffortRank(left.option.id) -
        reasoningEffortRank(right.option.id);
      return rankDelta !== 0 ? rankDelta : left.index - right.index;
    })
    .map(({ option }) => option);
}

const CANONICAL_REASONING_EFFORT_RANK: Readonly<Record<string, number>> = {
  off: 0,
  none: 0,
  disable: 0,
  disabled: 0,
  minimal: 1,
  low: 2,
  medium: 3,
  high: 4,
  xhigh: 5,
  max: 6,
  maximum: 6,
};

function reasoningEffortRank(id: string): number {
  const key = id.trim().toLowerCase().replace(/[_-]+/g, " ");
  if (key === "extra high" || key === "x high") {
    return CANONICAL_REASONING_EFFORT_RANK.xhigh ?? 5;
  }
  return CANONICAL_REASONING_EFFORT_RANK[key] ?? Number.POSITIVE_INFINITY;
}

/**
 * Resolve the model including aliases. Use the exact requested effort id
 * if advertised, otherwise use the lowest ranked effort.
 * On Grok 4.7, classification took 8 s there versus 14 s at the default
 * with the same verdicts. With no model or efforts, return null so the
 * host applies no override and the GUI names none.
 */
export function effectiveJudgeReasoningEffort(
  models: ReadonlyArray<GuiAgentModelOption>,
  modelSlug: string,
  requested: string | null,
): AgentReasoningEffortOption | null {
  const row = readableModelMatch(resolveModelBySlug(models, modelSlug));
  if (row === null) return null;
  const advertised = sortReasoningEffortOptions(row.supportedReasoningEfforts);
  if (advertised.length === 0) return null;
  if (requested !== null) {
    const match = advertised.find((option) => option.id === requested);
    if (match !== undefined) return match;
  }
  return advertised[0] ?? null;
}
