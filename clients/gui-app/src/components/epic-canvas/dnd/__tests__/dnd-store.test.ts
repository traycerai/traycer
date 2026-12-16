import { describe, expect, it } from "vitest";
import { readHeaderTabDragGhost } from "@/components/epic-canvas/dnd/dnd-store";
import { EMPTY_NOTIFICATION_INDICATOR_STATE } from "@/stores/notifications/notification-indicator-state";
import type { HeaderTabAppearance } from "@/stores/tabs/types";

/** The payload shape a header-tab draggable attaches to its dnd-kit `data`. */
function payloadWith(appearance: unknown): unknown {
  return {
    ghost: { appearance, indicatorState: EMPTY_NOTIFICATION_INDICATOR_STATE },
  };
}

describe("readHeaderTabDragGhost", () => {
  it("keeps a labelled tab's colours, in order, through the drag payload", () => {
    // Typed as the real type: this is what catches the guard drifting from it.
    const appearance: HeaderTabAppearance = {
      colors: ["#12ab34", "#34ab12"],
    };

    expect(readHeaderTabDragGhost(payloadWith(appearance))?.appearance).toEqual(
      appearance,
    );
  });

  it("preserves a colourless appearance instead of collapsing it to null", () => {
    const appearance: HeaderTabAppearance = { colors: [] };

    expect(readHeaderTabDragGhost(payloadWith(appearance))?.appearance).toEqual(
      appearance,
    );
  });

  it.each([
    ["a colour that is not a string", { colors: [42] }],
    ["colours that are not a list", { colors: "#12ab34" }],
    [
      "the single colour and icon an older build carried",
      {
        color: "#12ab34",
        icon: null,
      },
    ],
  ])("degrades %s to null but still returns the ghost", (_name, appearance) => {
    const ghost = readHeaderTabDragGhost(payloadWith(appearance));

    expect(ghost).not.toBeNull();
    expect(ghost?.appearance).toBeNull();
    expect(ghost?.indicatorState).toEqual(EMPTY_NOTIFICATION_INDICATOR_STATE);
  });

  it("returns null when the payload carries no ghost", () => {
    expect(readHeaderTabDragGhost({})).toBeNull();
  });
});
