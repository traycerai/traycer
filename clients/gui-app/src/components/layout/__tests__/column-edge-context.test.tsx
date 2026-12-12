import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import {
  ColumnEdgeContext,
  useHeaderMenuPlacement,
} from "@/components/layout/column-edge-context";
import type { EdgeSide } from "@/lib/layout/layout-arrangement";

function placementIn(edge: EdgeSide | null) {
  return renderHook(() => useHeaderMenuPlacement(), {
    wrapper: (props: { readonly children: ReactNode }) => (
      <ColumnEdgeContext.Provider value={edge}>
        {props.children}
      </ColumnEdgeContext.Provider>
    ),
  }).result.current;
}

describe("useHeaderMenuPlacement", () => {
  it("opens under the button, its end at the button's end, and may move to stay on screen, outside a column", () => {
    expect(placementIn(null)).toEqual({
      side: "bottom",
      align: "end",
      avoidCollisions: true,
    });
  });

  it("opens beside the column, from its row's start, without flipping, in a left column", () => {
    expect(placementIn("left")).toEqual({
      side: "right",
      align: "start",
      avoidCollisions: false,
    });
  });

  it("opens on the column's other side in a right column", () => {
    expect(placementIn("right")).toEqual({
      side: "left",
      align: "start",
      avoidCollisions: false,
    });
  });
});
