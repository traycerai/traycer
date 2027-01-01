// The vocabulary lists ids independently. Array equality catches omissions,
// duplicates and order changes. Check the picker subset separately.
import { describe, expect, it } from "vitest";
import {
  OFFICE_VIEW_CHOICES,
  OFFICE_VIEW_IDS,
  OFFICE_VIEW_LABELS,
} from "@/lib/comm-graph/office/office-view-vocabulary";
import { OFFICE_VIEWS } from "@/lib/comm-graph/office/views/office-view";

describe("OFFICE_VIEW_IDS vs the registry", () => {
  it("names every registered view exactly once, in the registry's own order", () => {
    expect(OFFICE_VIEW_IDS).toEqual(Object.keys(OFFICE_VIEWS));
  });

  it("offers exactly the four supported choices, Auto and the retired views excluded", () => {
    // The renderer registry retains legacy layouts; the picker offers only
    // these four choices. Keep this expectation independent of the registry.
    expect(OFFICE_VIEW_CHOICES).toEqual([
      "floor",
      "building",
      "mission-control",
      "campus",
    ]);
  });
});

// Settings reads labels without loading the registry and all its planners
// and painters, so verify that the two copies stay in sync.
describe("OFFICE_VIEW_LABELS vs the registry", () => {
  it("matches the registry's own label for every view", () => {
    for (const id of OFFICE_VIEW_IDS) {
      expect(OFFICE_VIEW_LABELS[id]).toBe(OFFICE_VIEWS[id].label);
    }
  });
});
