import { describe, expect, it } from "vitest";
import {
  renameTier,
  tierNameProblem,
  draftFromPolicy,
  seededRoutingPolicy,
} from "@/components/settings/model-routing/routing-draft";

describe("routing draft tier names", () => {
  it("rejects a rename whose displayed name matches another tier", () => {
    const draft = draftFromPolicy(
      {
        ...seededRoutingPolicy(),
        tierGroups: [
          { id: "Standard", candidates: [] },
          { id: "Custom", candidates: [] },
        ],
      },
      null,
    );
    const key = draft.tiers[1].key;
    expect(tierNameProblem(draft, key, "standard")).toBe(
      "Another tier has this name",
    );
    expect(renameTier(draft, key, "standard")).toBe(draft);
  });
});
