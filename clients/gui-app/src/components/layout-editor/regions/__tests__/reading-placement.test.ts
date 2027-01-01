import { describe, expect, it } from "vitest";
import {
  densityDescription,
  locationDescription,
} from "@/components/layout-editor/regions/reading-placement";
import {
  DEFAULT_ARRANGEMENT,
  type LayoutArrangement,
} from "@/lib/layout/layout-arrangement";

describe("the sentences that name the spot", () => {
  it("says the monitor shows CPU alone where Auto is compact", () => {
    expect(densityDescription("resourceMonitor", "side-strip", "left")).toBe(
      "Auto is compact in a side strip, showing CPU only.",
    );
  });

  it("says how two readings in the tab strip share it", () => {
    const both: LayoutArrangement = {
      ...DEFAULT_ARRANGEMENT,
      usageHost: "header",
      resourceHost: "header",
      tabStripPlacement: "top",
    };
    expect(locationDescription("usageLimits", both)).toBe(
      "Sits before History, beside Resource monitor.",
    );
    expect(
      locationDescription("resourceMonitor", {
        ...both,
        tabStripPlacement: "right",
      }),
    ).toBe("Sits above the account, beside Usage limits.");
    expect(
      locationDescription("usageLimits", {
        ...both,
        resourceHost: "status-bar",
      }),
    ).toBe("Sits before History.");
  });
});
