import { describe, expect, it } from "vitest";
import type { GuiAgentModelOption } from "@traycer/protocol/host/agent/gui/unary-schemas";
import {
  effortUnion,
  matchedModels,
  patternEffort,
} from "@/components/settings/model-routing/routing-pattern";
import { routingModel } from "@/components/settings/model-routing/__tests__/routing-model-fixture";

const MODELS: readonly GuiAgentModelOption[] = [
  routingModel("opus-next", "opus", ["low", "medium"], "medium"),
  routingModel("opus", "Opus", ["low", "high"], "low"),
  routingModel("sonnet", "Sonnet", ["max"], "max"),
];

describe("matchedModels", () => {
  it("tries the exact id before a model that only has it as its name", () => {
    expect(matchedModels(MODELS, "opus").map((model) => model.slug)).toEqual([
      "opus",
      "opus-next",
    ]);
  });
});

describe("patternEffort", () => {
  const matches = matchedModels(MODELS, "*opus*");

  it("offers each level of the matched models once", () => {
    expect(effortUnion(matches).map((effort) => effort.id)).toEqual([
      "low",
      "medium",
      "high",
    ]);
  });

  it("starts at high, and takes the level the slider was moved to", () => {
    expect(patternEffort({ matches, chosen: null, stored: null })).toBe("high");
    expect(patternEffort({ matches, chosen: "medium", stored: null })).toBe(
      "medium",
    );
  });

  it("keeps a stored default of the model's own until the slider moves", () => {
    const stored = {
      harnessId: "claude" as const,
      modelFamily: "*opus*",
      reasoningEffort: null,
    };
    expect(patternEffort({ matches, chosen: null, stored })).toBeNull();
    expect(patternEffort({ matches, chosen: "low", stored })).toBe("low");
  });

  it("keeps the stored level when nothing can be checked against", () => {
    const stored = {
      harnessId: "claude" as const,
      modelFamily: "*opus*",
      reasoningEffort: "ultra",
    };
    expect(patternEffort({ matches: [], chosen: null, stored })).toBe("ultra");
  });

  it("saves no level for matches that offer none", () => {
    const plain = [routingModel("plain", "Plain", [], null)];
    const stored = {
      harnessId: "claude" as const,
      modelFamily: "plain*",
      reasoningEffort: "high",
    };
    expect(
      patternEffort({ matches: plain, chosen: "high", stored }),
    ).toBeNull();
  });
});
