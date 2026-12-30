import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { CanvasCursors } from "@/components/canvas-artifact/canvas-presence";
import { useCanvasSelectionStore } from "@/components/canvas-artifact/canvas-selection-store";
import type {
  CanvasPresenceSnapshot,
  CanvasRecordsPresencePort,
} from "@/components/canvas-artifact/canvas-layout-store";

const SOMEBODY_ELSE: CanvasPresenceSnapshot = {
  cursors: [
    {
      key: "other",
      page: "page",
      x: 10,
      y: 10,
      user: { name: "Sam", color: "#ff0000" },
    },
  ],
  drags: [],
};

const presence: CanvasRecordsPresencePort = {
  getSnapshot: () => SOMEBODY_ELSE,
  subscribe: () => () => undefined,
  publishCursor: () => undefined,
  clearCursor: () => undefined,
  publishDrag: () => undefined,
  endDrag: () => undefined,
};

afterEach(cleanup);

describe("<CanvasCursors />", () => {
  it("leaves another person's cursor out of a photograph of the window", () => {
    render(
      <CanvasCursors
        presence={presence}
        page="page"
        viewer={{ name: "You", color: "#00ff00" }}
        viewport={{ x: 0, y: 0, zoom: 1 }}
      />,
    );
    const isInvisible = () =>
      screen.getByText("Sam").closest(".invisible") !== null;
    expect(isInvisible()).toBe(false);

    act(() => useCanvasSelectionStore.getState().setCapturing(true));
    expect(isInvisible()).toBe(true);

    act(() => useCanvasSelectionStore.getState().setCapturing(false));
    expect(isInvisible()).toBe(false);
  });
});
