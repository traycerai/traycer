import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type {
  AgentReasoningEffortOption,
  GuiAgentModelOption,
} from "@traycer/protocol/host/agent/gui/unary-schemas";
import {
  resolveModelFamilyAgainstCatalog,
  type TierCandidate,
} from "@traycer/protocol/host/fallback-policy";

/** A tier row is a pattern when it has a `*`; without one it names a model. */
export function isModelPattern(modelFamily: string): boolean {
  return modelFamily.includes("*");
}

const EXAMPLE_PATTERNS: Partial<Record<GuiHarnessId, string>> = {
  claude: "*opus*",
  codex: "*gpt*",
  antigravity: "*gemini*",
  opencode: "*kimi*",
  grok: "*grok*",
  cursor: "*composer*",
};

export function examplePattern(harnessId: GuiHarnessId): string {
  return EXAMPLE_PATTERNS[harnessId] ?? "*mini*";
}

/** The models `family` reaches, in the order routing tries them. */
export function matchedModels(
  models: readonly GuiAgentModelOption[],
  family: string,
): readonly GuiAgentModelOption[] {
  return resolveModelFamilyAgainstCatalog(models, family).flatMap((slug) => {
    const model = models.find((candidate) => candidate.slug === slug);
    return model === undefined ? [] : [model];
  });
}

/** Every effort level any of `models` has, each once. */
export function effortUnion(
  models: readonly GuiAgentModelOption[],
): readonly AgentReasoningEffortOption[] {
  const byId = new Map(
    models.flatMap((model) =>
      model.supportedReasoningEfforts.map(
        (effort) => [effort.id, effort] as const,
      ),
    ),
  );
  return [...byId.values()];
}

/**
 * The effort a pattern would be saved with. A level the person moved the
 * slider to wins; then the one the row already stores for this same pattern,
 * including none (the model's own default); then "high", or the first match's
 * default. With nothing matched there are no levels to check against, so what
 * is chosen or stored stays; matches that offer no level are saved with none.
 */
export function patternEffort(input: {
  readonly matches: readonly GuiAgentModelOption[];
  readonly chosen: string | null;
  /** The row being changed, when it is this same pattern. */
  readonly stored: TierCandidate | null;
}): string | null {
  const { matches, chosen, stored } = input;
  if (matches.length === 0) return chosen ?? stored?.reasoningEffort ?? null;
  const efforts = effortUnion(matches);
  const offered = (effort: string | null): boolean =>
    efforts.some((option) => option.id === effort);
  if (chosen !== null && offered(chosen)) return chosen;
  if (stored !== null) {
    const kept = stored.reasoningEffort;
    if (kept === null || offered(kept)) return kept;
  }
  if (efforts.length === 0) return null;
  return offered("high") ? "high" : matches[0].defaultReasoningEffort;
}
