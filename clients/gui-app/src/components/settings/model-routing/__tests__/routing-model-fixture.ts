import type { GuiAgentModelOption } from "@traycer/protocol/host/agent/gui/unary-schemas";

export function routingModel(
  slug: string,
  label: string,
  efforts: readonly string[],
  defaultReasoningEffort: string | null,
): GuiAgentModelOption {
  return {
    harnessId: "claude",
    slug,
    label,
    description: null,
    contextWindow: null,
    maxOutputTokens: null,
    defaultReasoningEffort,
    supportedReasoningEfforts: efforts.map((id) => ({
      id,
      label: id,
      description: null,
    })),
    defaultServiceTier: null,
    supportedServiceTiers: [],
    metadata: {},
  };
}
