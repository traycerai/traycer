import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { createContext, Profiler, use, type ReactNode } from "react";
import {
  useMeasuredElement,
  useMeasuredElementHeight,
  useMeasureElement,
  type MeasuredElement,
} from "@/hooks/ui/use-measured-element-height";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";

/**
 * The chat-tile ResizeObserver->prop
 * contract was previously pinned only via a hand-copied structural twin,
 * which could not fail for a real production lifecycle defect. This is the
 * SAME hook `chat-tile.tsx` consumes - not a duplicate re-implementation.
 */
function MeasuredHeightProbe(props: { readonly mounted: boolean }): ReactNode {
  const { setElement, element, height } = useMeasuredElementHeight(false);
  return (
    <div>
      <span data-testid="probe-height">
        {element === null ? "unmounted" : String(height)}
      </span>
      {props.mounted ? (
        <div ref={setElement} data-testid="probe-target" />
      ) : null}
    </div>
  );
}

function stubHeight(heightPx: number): () => void {
  const spy = vi
    .spyOn(Element.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: Element) {
      const targeted = this.getAttribute("data-testid") === "probe-target";
      return {
        x: 0,
        y: 0,
        width: 0,
        height: targeted ? heightPx : 0,
        top: 0,
        left: 0,
        right: 0,
        bottom: targeted ? heightPx : 0,
        toJSON: () => ({}),
      };
    });
  return () => spy.mockRestore();
}

describe("useMeasuredElementHeight", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("reports 'unmounted' (via the null element) before the ref attaches", () => {
    render(<MeasuredHeightProbe mounted={false} />);
    expect(screen.getByTestId("probe-height").textContent).toBe("unmounted");
  });

  it("measures and rounds up the attached element's height", () => {
    const restore = stubHeight(119.4);
    render(<MeasuredHeightProbe mounted />);
    expect(screen.getByTestId("probe-height").textContent).toBe("120");
    restore();
  });

  it("ignores a non-positive reading and keeps the last known height", () => {
    const restore = stubHeight(150);
    const { rerender } = render(<MeasuredHeightProbe mounted />);
    expect(screen.getByTestId("probe-height").textContent).toBe("150");
    restore();

    // `height` state is independent of element identity - it survives the
    // target unmounting. jsdom's ResizeObserver does not fire on a bare
    // `getBoundingClientRect` change, so toggle the target off and back on
    // (SAME hook instance, not a fresh render) to force the layout effect's
    // initial measurement to re-run against the now-zero stub - the real
    // regression this guards is `nextHeight <= 0` collapsing reserved
    // layout space to zero instead of keeping the prior value.
    const restoreZero = stubHeight(0);
    act(() => {
      rerender(<MeasuredHeightProbe mounted={false} />);
    });
    act(() => {
      rerender(<MeasuredHeightProbe mounted />);
    });
    expect(screen.getByTestId("probe-height").textContent).toBe("150");
    restoreZero();
  });

  it("re-measures after the element unmounts and a new one attaches", () => {
    const restore = stubHeight(80);
    const { rerender } = render(<MeasuredHeightProbe mounted />);
    expect(screen.getByTestId("probe-height").textContent).toBe("80");

    act(() => {
      rerender(<MeasuredHeightProbe mounted={false} />);
    });
    restore();

    const restoreNext = stubHeight(210);
    act(() => {
      rerender(<MeasuredHeightProbe mounted />);
    });
    expect(screen.getByTestId("probe-height").textContent).toBe("210");
    restoreNext();
  });
});

function HeldHeightProbe(props: {
  readonly held: boolean;
  readonly onRender: () => void;
}): ReactNode {
  const { setElement, height } = useMeasuredElementHeight(props.held);
  return (
    <Profiler id="held-probe" onRender={props.onRender}>
      <span data-testid="probe-height">{String(height)}</span>
      <div ref={setElement} data-testid="probe-target" />
    </Profiler>
  );
}

const HeldContext = createContext(false);

/** Measures for its owner, as `ChatTileOnScreen` does for the chat's tile. */
function MeasuresForOwner(props: { readonly dock: MeasuredElement }): null {
  useMeasureElement(
    props.dock.element,
    use(HeldContext),
    props.dock.setHeight,
    "before-paint",
  );
  return null;
}

const ownerDraws = vi.fn();

function OwnerOfMeasured(): ReactNode {
  ownerDraws();
  const dock = useMeasuredElement();
  const { setElement, height } = dock;
  return (
    <>
      <span data-testid="probe-height">{String(height)}</span>
      <div ref={setElement} data-testid="probe-target" />
      <MeasuresForOwner dock={dock} />
    </>
  );
}

describe("useMeasuredElementHeight while held", () => {
  let setTargetHeight: (heightPx: number) => void;

  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    DeliverableResizeObserver.instances.clear();
  });

  /** Pins the probe target's height; `setTargetHeight` moves it later. */
  function pinTargetHeight(heightPx: number): void {
    let current = heightPx;
    setTargetHeight = (next) => {
      current = next;
    };
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function (this: Element) {
        const targeted = this.getAttribute("data-testid") === "probe-target";
        const height = targeted ? current : 0;
        return {
          x: 0,
          y: 0,
          width: 0,
          height,
          top: 0,
          left: 0,
          right: 0,
          bottom: height,
          toJSON: () => ({}),
        };
      },
    );
  }

  function deliver(): void {
    act(() => {
      DeliverableResizeObserver.deliver();
    });
  }

  function reportedHeight(): string | null {
    return screen.getByTestId("probe-height").textContent;
  }

  /** Mounted at 100 and settled, then held with the dock's banner dropped to
   *  60: the hold's first delivery, which is its baseline. */
  function holdAfterBannerDrop(onRender: () => void) {
    pinTargetHeight(100);
    const view = render(<HeldHeightProbe held={false} onRender={onRender} />);
    deliver();
    setTargetHeight(60);
    view.rerender(<HeldHeightProbe held onRender={onRender} />);
    deliver();
    return view;
  }

  it("keeps the height through the shrink a hold begins with", () => {
    holdAfterBannerDrop(() => undefined);
    expect(reportedHeight()).toBe("100");
  });

  it("holds for an owner that is not drawn when the hold begins or ends", () => {
    pinTargetHeight(100);
    const owner = <OwnerOfMeasured />;
    const view = render(<HeldContext value={false}>{owner}</HeldContext>);
    deliver();
    setTargetHeight(140);
    act(() => {
      DeliverableResizeObserver.deliver();
      // The visible dock and its owner's inset must paint together.
      expect(reportedHeight()).toBe("140");
    });
    ownerDraws.mockClear();

    setTargetHeight(90);
    view.rerender(<HeldContext value>{owner}</HeldContext>);
    deliver();
    expect(reportedHeight()).toBe("140");

    setTargetHeight(140);
    view.rerender(<HeldContext value={false}>{owner}</HeldContext>);
    deliver();
    expect(reportedHeight()).toBe("140");
    expect(ownerDraws).not.toHaveBeenCalled();
  });

  it("grows the height by what the element grows after the hold began", () => {
    holdAfterBannerDrop(() => undefined);
    setTargetHeight(75);
    deliver();
    expect(reportedHeight()).toBe("115");
  });

  it("neither changes the height nor re-renders when released at the height it reports", () => {
    const onRender = vi.fn();
    const { rerender } = holdAfterBannerDrop(onRender);
    setTargetHeight(75);
    deliver();
    expect(reportedHeight()).toBe("115");

    setTargetHeight(115);
    act(() => {
      rerender(<HeldHeightProbe held={false} onRender={onRender} />);
    });
    onRender.mockClear();
    deliver();
    expect(reportedHeight()).toBe("115");
    expect(onRender).not.toHaveBeenCalled();
  });

  it("takes the true height on the first delivery after a release", () => {
    const { rerender } = holdAfterBannerDrop(() => undefined);
    setTargetHeight(75);
    deliver();
    expect(reportedHeight()).toBe("115");

    // The element is as it was at the last delivery, so only the release's
    // fresh observation delivers it.
    act(() => {
      rerender(<HeldHeightProbe held={false} onRender={() => undefined} />);
    });
    deliver();
    expect(reportedHeight()).toBe("75");
  });

  it("reports the first real change of a hold that begins at an unchanged size", () => {
    pinTargetHeight(100);
    const { rerender } = render(
      <HeldHeightProbe held={false} onRender={() => undefined} />,
    );
    deliver();
    act(() => {
      rerender(<HeldHeightProbe held onRender={() => undefined} />);
    });
    deliver();
    expect(reportedHeight()).toBe("100");

    setTargetHeight(300);
    deliver();
    expect(reportedHeight()).toBe("300");
  });

  it("reads no layout in the commit that begins or releases a hold", () => {
    pinTargetHeight(100);
    const { rerender } = render(
      <HeldHeightProbe held={false} onRender={() => undefined} />,
    );
    deliver();
    const reads = vi.spyOn(Element.prototype, "getBoundingClientRect");

    reads.mockClear();
    act(() => {
      rerender(<HeldHeightProbe held onRender={() => undefined} />);
    });
    expect(reads).not.toHaveBeenCalled();

    act(() => {
      rerender(<HeldHeightProbe held={false} onRender={() => undefined} />);
    });
    expect(reads).not.toHaveBeenCalled();
  });

  it("tracks a change an element that mounts held makes before its first delivery", () => {
    pinTargetHeight(64);
    render(<HeldHeightProbe held onRender={() => undefined} />);

    setTargetHeight(94);
    deliver();
    expect(reportedHeight()).toBe("94");
  });

  it("reports the first delivery of an element that mounts held with no height yet, then tracks it", () => {
    pinTargetHeight(0);
    render(<HeldHeightProbe held onRender={() => undefined} />);

    setTargetHeight(80);
    deliver();
    expect(reportedHeight()).toBe("80");

    setTargetHeight(95);
    deliver();
    expect(reportedHeight()).toBe("95");
  });

  it("carries fractional heights unrounded, so a release at the held height changes nothing", () => {
    const onRender = vi.fn();
    pinTargetHeight(100.6);
    const { rerender } = render(
      <HeldHeightProbe held={false} onRender={onRender} />,
    );
    deliver();
    setTargetHeight(60.2);
    act(() => {
      rerender(<HeldHeightProbe held onRender={onRender} />);
    });
    deliver();
    setTargetHeight(90.9);
    deliver();
    expect(reportedHeight()).toBe("132");

    setTargetHeight(131.3);
    act(() => {
      rerender(<HeldHeightProbe held={false} onRender={onRender} />);
    });
    onRender.mockClear();
    deliver();
    expect(reportedHeight()).toBe("132");
    expect(onRender).not.toHaveBeenCalled();
  });
});
