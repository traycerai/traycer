import { act, cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import {
  CHAT_DOCK_OVERLAY_LIST_ATTRIBUTE,
  CHAT_DOCK_ROOM_STRIP_ATTRIBUTE,
  useLowerSurfacesInsetHeight,
} from "@/components/chat/chat-dock-overlay-list";

interface InsetProbeProps {
  readonly children: ReactNode;
}

function InsetProbe(props: InsetProbeProps): ReactNode {
  const { setElement, element, height } = useLowerSurfacesInsetHeight(false);
  return (
    <div>
      <span data-testid="inset-height">
        {element === null ? "unmounted" : String(height)}
      </span>
      <div ref={setElement} data-testid="lower-surfaces">
        {props.children}
      </div>
    </div>
  );
}

function rectWithHeight(height: number): DOMRect {
  return {
    x: 0,
    y: 0,
    width: 400,
    height,
    top: 0,
    left: 0,
    right: 400,
    bottom: height,
    toJSON: () => ({}),
  };
}

function stubGeometry(
  heights: Record<string, number>,
  clientRectCounts: Record<string, number>,
): void {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const id = this.getAttribute("data-testid") ?? "";
      return rectWithHeight(heights[id] ?? 0);
    },
  );
  vi.spyOn(Element.prototype, "getClientRects").mockImplementation(
    function (this: Element) {
      const id = this.getAttribute("data-testid") ?? "";
      const count = clientRectCounts[id] ?? 0;
      const rects = Array.from({ length: count }, () =>
        rectWithHeight(heights[id] ?? 0),
      );
      const list: DOMRectList = {
        length: rects.length,
        item: (index: number) => rects[index] ?? null,
        [Symbol.iterator]: () => rects[Symbol.iterator](),
      };
      return list;
    },
  );
}

describe("useLowerSurfacesInsetHeight", () => {
  const originalResizeObserver = globalThis.ResizeObserver;

  beforeEach(() => {
    DeliverableResizeObserver.instances.clear();
    globalThis.ResizeObserver = DeliverableResizeObserver;
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    DeliverableResizeObserver.instances.clear();
    globalThis.ResizeObserver = originalResizeObserver;
  });

  it("subtracts a marked overlay list from the lower surfaces height on attach and resize", () => {
    const heights: Record<string, number> = {
      "lower-surfaces": 310,
      "overlay-list": 200,
    };
    stubGeometry(heights, {});

    render(
      <InsetProbe>
        <div
          data-testid="overlay-list"
          {...{ [CHAT_DOCK_OVERLAY_LIST_ATTRIBUTE]: "" }}
        />
      </InsetProbe>,
    );
    expect(screen.getByTestId("inset-height").textContent).toBe("110");

    // List eases taller while the composer stays 110px: inset stays 110px.
    heights["lower-surfaces"] = 360.3333;
    heights["overlay-list"] = 250.3333;
    act(() => {
      DeliverableResizeObserver.deliver();
    });
    expect(screen.getByTestId("inset-height").textContent).toBe("110");
  });

  it("counts a nested overlay list mark once instead of double-subtracting it", () => {
    stubGeometry(
      {
        "lower-surfaces": 350,
        "outer-list": 240,
        "inner-switcher": 36,
      },
      {},
    );

    render(
      <InsetProbe>
        <div
          data-testid="outer-list"
          {...{ [CHAT_DOCK_OVERLAY_LIST_ATTRIBUTE]: "" }}
        >
          <div
            data-testid="inner-switcher"
            {...{ [CHAT_DOCK_OVERLAY_LIST_ATTRIBUTE]: "" }}
          />
        </div>
      </InsetProbe>,
    );
    expect(screen.getByTestId("inset-height").textContent).toBe("110");
  });

  it("keeps a marked list inside a room strip that has a box, and subtracts it when the strip is display: contents", () => {
    const heights: Record<string, number> = {
      "lower-surfaces": 260,
      "room-strip": 150,
      "strip-list": 120,
    };
    const clientRectCounts: Record<string, number> = {
      "room-strip": 1,
    };
    stubGeometry(heights, clientRectCounts);

    render(
      <InsetProbe>
        <div
          data-testid="room-strip"
          {...{ [CHAT_DOCK_ROOM_STRIP_ATTRIBUTE]: "" }}
        >
          <div
            data-testid="strip-list"
            {...{ [CHAT_DOCK_OVERLAY_LIST_ATTRIBUTE]: "" }}
          />
        </div>
      </InsetProbe>,
    );
    // Short-landscape: room strip has a box, so the open list counts toward inset.
    expect(screen.getByTestId("inset-height").textContent).toBe("260");

    // Leaving short-landscape: room strip becomes display: contents (0 client rects)
    // and the overlay resizes; the open list is subtracted again.
    clientRectCounts["room-strip"] = 0;
    heights["lower-surfaces"] = 262;
    act(() => {
      DeliverableResizeObserver.deliver();
    });
    expect(screen.getByTestId("inset-height").textContent).toBe("142");
  });
});
