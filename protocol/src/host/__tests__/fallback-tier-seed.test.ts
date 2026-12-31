import { describe, expect, it } from "vitest";
import {
  createDefaultFallbackPolicy,
  fallbackPolicySchema,
  resolveModelFamilyAgainstCatalog,
} from "@traycer/protocol/host/fallback-policy";
import {
  buildSeededFallbackTierGroups,
  SEEDED_DEFAULT_TIER_GROUP_ID,
} from "@traycer/protocol/host/fallback-tier-seed";

describe("the seeded tiers", () => {
  it("make a policy that can be saved as it is", () => {
    const policy = {
      ...createDefaultFallbackPolicy(),
      tierGroups: buildSeededFallbackTierGroups(),
      defaultTierGroupId: SEEDED_DEFAULT_TIER_GROUP_ID,
    };
    expect(fallbackPolicySchema.parse(policy)).toEqual(policy);
  });

  it("are fresh on every call", () => {
    buildSeededFallbackTierGroups()[0].candidates.pop();
    expect(buildSeededFallbackTierGroups()[0].candidates).toHaveLength(2);
  });
});

describe("resolveModelFamilyAgainstCatalog", () => {
  it("puts an exact id ahead of a model that only has that name", () => {
    const catalog = [
      { slug: "gpt-old", label: "gpt" },
      { slug: "gpt", label: "GPT 6" },
    ];
    expect(resolveModelFamilyAgainstCatalog(catalog, "GPT")).toEqual([
      "gpt",
      "gpt-old",
    ]);
  });
});
