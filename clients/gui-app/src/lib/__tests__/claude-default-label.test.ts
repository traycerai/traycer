import { describe, expect, it } from "vitest";
import type { GuiAgentModelOption } from "@traycer/protocol/host/index";
import { claudeDefaultLabel } from "@/lib/model-label";

function claudeDefault(
  metadata: GuiAgentModelOption["metadata"],
): GuiAgentModelOption {
  return {
    harnessId: "claude",
    slug: "default",
    label: "Default (Sonnet 4.6)",
    description: null,
    contextWindow: null,
    maxOutputTokens: null,
    defaultReasoningEffort: null,
    supportedReasoningEfforts: [],
    defaultServiceTier: null,
    supportedServiceTiers: [],
    metadata,
  };
}

describe("claudeDefaultLabel", () => {
  it.each([
    ["claude-opus-5-6", "Default (Opus 5.6)"],
    ["claude-fable-5-2", "Default (Fable 5.2)"],
    ["claude-opus-5[1m]", "Default (Opus 5)"],
    ["claude-haiku-4-5-20251001", "Default (Haiku 4.5)"],
    ["claude-sonnet-4-20250514", "Default (Sonnet 4)"],
    ["us.anthropic.claude-opus-5-6-v1:0", "Default (Opus 5.6)"],
    ["anthropic/claude-opus-4.8", "Default (Opus 4.8)"],
    ["gateway-routed-model", "Default"],
  ])("names %s from the id, not from the row's label", (id, label) => {
    expect(claudeDefaultLabel(claudeDefault({ resolvedModel: id }))).toBe(
      label,
    );
  });

  it("names no model when Claude resolved none or did not answer", () => {
    expect(claudeDefaultLabel(claudeDefault({}))).toBe("Default");
    expect(
      claudeDefaultLabel(
        claudeDefault({
          resolvedModel: "claude-opus-5-6",
          catalogServedStale: true,
        }),
      ),
    ).toBe("Default");
  });
});
