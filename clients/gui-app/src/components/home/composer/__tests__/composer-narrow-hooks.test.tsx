import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import { useComposerNarrowObserver } from "@/components/home/composer/composer-narrow-hooks";
import { NARROW_BREAKPOINT_PX } from "@/components/home/composer/composer-narrow-context-internal";

/** The consumer shape `ComposerShell` has: the ref on a frame, the answer read in render. */
function NarrowProbe(props: { readonly tick: number }): ReactNode {
  const { ref, isNarrow } = useComposerNarrowObserver();
  return (
    <div ref={ref} data-testid="narrow-frame" data-tick={props.tick}>
      {String(isNarrow)}
    </div>
  );
}

/** Pins the frame's width; every other element reads 0. */
function stubFrameWidth(widthPx: number): {
  readonly setWidth: (next: number) => void;
  readonly frameReads: () => number;
} {
  let width = widthPx;
  const spy = vi
    .spyOn(Element.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: Element) {
      const framed = this.getAttribute("data-testid") === "narrow-frame";
      return {
        x: 0,
        y: 0,
        width: framed ? width : 0,
        height: 0,
        top: 0,
        left: 0,
        right: framed ? width : 0,
        bottom: 0,
        toJSON: () => ({}),
      };
    });
  return {
    setWidth: (next) => {
      width = next;
    },
    frameReads: () =>
      spy.mock.contexts.filter(
        (context) =>
          context instanceof Element &&
          context.getAttribute("data-testid") === "narrow-frame",
      ).length,
  };
}

/** Delivers one entry whose border box is `inlineSize` wide to the frame's observer. */
function deliverBorderBox(inlineSize: number): void {
  const target = screen.getByTestId("narrow-frame");
  const [observer] = [...DeliverableResizeObserver.instances];
  const size: ResizeObserverSize = { inlineSize, blockSize: 0 };
  const entry: ResizeObserverEntry = {
    target,
    contentRect: new DOMRect(0, 0, inlineSize, 0),
    borderBoxSize: [size],
    contentBoxSize: [size],
    devicePixelContentBoxSize: [size],
  };
  act(() => {
    observer.callback([entry], observer);
  });
}

function answer(): string | null {
  return screen.getByTestId("narrow-frame").textContent;
}

describe("useComposerNarrowObserver", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    DeliverableResizeObserver.instances.clear();
  });

  it.each([
    ["a narrow element", NARROW_BREAKPOINT_PX - 1, "true"],
    ["a wide element", NARROW_BREAKPOINT_PX, "false"],
  ])(
    "reports the real answer for %s at its first render",
    (_name, width, expected) => {
      stubFrameWidth(width);
      render(<NarrowProbe tick={0} />);
      expect(answer()).toBe(expected);
    },
  );

  it("takes the answer from the delivered border box and reads no width in the callback", () => {
    const frame = stubFrameWidth(NARROW_BREAKPOINT_PX + 100);
    const { rerender } = render(<NarrowProbe tick={0} />);
    const readsAfterMount = frame.frameReads();

    rerender(<NarrowProbe tick={1} />);
    expect(frame.frameReads()).toBe(readsAfterMount);

    deliverBorderBox(NARROW_BREAKPOINT_PX - 1);
    expect(answer()).toBe("true");
    expect(frame.frameReads()).toBe(readsAfterMount);
  });

  it("answers from the delivered box when the mount read was scaled by a transform", () => {
    // Under a zooming dialog the element's bounding box reads 500 while its
    // layout width, which the observer delivers, is 520.
    stubFrameWidth(NARROW_BREAKPOINT_PX - 12);
    render(<NarrowProbe tick={0} />);
    expect(answer()).toBe("true");

    deliverBorderBox(NARROW_BREAKPOINT_PX + 8);
    expect(answer()).toBe("false");
  });

  it("flips to narrow and back as a delivered resize crosses the breakpoint", () => {
    const frame = stubFrameWidth(NARROW_BREAKPOINT_PX + 100);
    render(<NarrowProbe tick={0} />);
    expect(answer()).toBe("false");

    frame.setWidth(NARROW_BREAKPOINT_PX - 100);
    act(() => {
      DeliverableResizeObserver.deliver();
    });
    expect(answer()).toBe("true");

    frame.setWidth(NARROW_BREAKPOINT_PX + 100);
    act(() => {
      DeliverableResizeObserver.deliver();
    });
    expect(answer()).toBe("false");
  });
});
