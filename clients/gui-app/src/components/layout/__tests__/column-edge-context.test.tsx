import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import {
  ColumnCoversScreenContext,
  ColumnEdgeContext,
  useColumnOverlayPlacement,
} from "@/components/layout/column-edge-context";
import type { EdgeSide } from "@/lib/layout/layout-arrangement";

function placementIn(
  edge: EdgeSide | null,
  anchor: "top" | "row" | "foot",
  coversScreen: boolean,
) {
  return renderHook(() => useColumnOverlayPlacement(anchor), {
    wrapper: (props: { readonly children: ReactNode }) => (
      <ColumnEdgeContext.Provider value={edge}>
        <ColumnCoversScreenContext.Provider value={coversScreen}>
          {props.children}
        </ColumnCoversScreenContext.Provider>
      </ColumnEdgeContext.Provider>
    ),
  }).result.current;
}

describe("useColumnOverlayPlacement", () => {
  it("opens on the side of the column away from its edge", () => {
    expect(placementIn("left", "row", false)).toEqual({
      side: "right",
      align: "start",
    });
    expect(placementIn("right", "foot", false)).toEqual({
      side: "left",
      align: "end",
    });
  });

  it("leaves the caller its own placement outside a column, or in one that covers the screen", () => {
    expect(placementIn(null, "row", false)).toBeNull();
    expect(placementIn("left", "row", true)).toBeNull();
  });
});
