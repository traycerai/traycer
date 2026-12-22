import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useSectionHeaderDrag } from "../use-section-header-drag";

function SectionDragHarness(props: {
  readonly keys: readonly string[];
  readonly onReorder: (next: readonly string[]) => void;
  readonly onFold: () => void;
}): ReactNode {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const { draggingKey, dropIndicator, headerPointerProps } =
    useSectionHeaderDrag({
      scroller,
      groupBy: "kind",
      headedSectionKeys: props.keys,
      onReorder: props.onReorder,
    });
  return (
    <div
      ref={setScroller}
      data-testid="scroller"
      data-dragging={draggingKey ?? ""}
      data-indicator={
        dropIndicator === null
          ? ""
          : `${dropIndicator.targetKey}:${dropIndicator.edge}`
      }
    >
      {props.keys.map((key) => (
        <div
          key={key}
          data-testid={`section-${key}`}
          data-task-list-section-headed={key}
        >
          <button
            type="button"
            data-testid={`task-list-section-header-${key}`}
            {...headerPointerProps(key)}
            onClick={props.onFold}
          >
            {key}
          </button>
        </div>
      ))}
    </div>
  );
}

function rect(top: number, height: number): DOMRect {
  return {
    top,
    bottom: top + height,
    left: 0,
    right: 240,
    width: 240,
    height,
    x: 0,
    y: top,
    toJSON: () => ({}),
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useSectionHeaderDrag", () => {
  it("recomputes drop target when the scroller scrolls mid-drag (e.g. via mouse wheel)", () => {
    const onReorder = vi.fn();
    const view = render(
      <SectionDragHarness
        keys={["a", "b", "c"]}
        onReorder={onReorder}
        onFold={() => undefined}
      />,
    );
    // Rerender once so `scrollerRef.current` is populated in the hook.
    view.rerender(
      <SectionDragHarness
        keys={["a", "b", "c"]}
        onReorder={onReorder}
        onFold={() => undefined}
      />,
    );

    const scroller = screen.getByTestId("scroller");
    let scrollOffset = 0;
    const setRects = (
      id: string,
      baseTop: number,
      sectionHeight: number,
    ): void => {
      vi.spyOn(
        screen.getByTestId(`section-${id}`),
        "getBoundingClientRect",
      ).mockImplementation(() => rect(baseTop - scrollOffset, sectionHeight));
      vi.spyOn(
        screen.getByTestId(`task-list-section-header-${id}`),
        "getBoundingClientRect",
      ).mockImplementation(() => rect(baseTop - scrollOffset, 30));
    };
    setRects("a", 0, 100);
    setRects("b", 100, 100);
    setRects("c", 200, 100);

    const headerA = screen.getByTestId("task-list-section-header-a");
    fireEvent.pointerDown(headerA, {
      button: 0,
      isPrimary: true,
      pointerId: 1,
      clientY: 15,
    });
    // Cross the drag threshold onto section B's header (still above C).
    fireEvent.pointerMove(window, { pointerId: 1, clientY: 120 });
    expect(scroller.dataset.dragging).toBe("a");
    expect(scroller.dataset.indicator).toBe("b:after");

    // Simulate wheel scroll shifting C under the stationary pointer (no pointermove).
    scrollOffset = 100;
    act(() => {
      fireEvent.scroll(scroller);
    });
    expect(scroller.dataset.indicator).toBe("c:after");

    fireEvent.pointerUp(window, { pointerId: 1, clientY: 120 });
    expect(onReorder).toHaveBeenCalledWith(["b", "c", "a"]);
  });

  it("ignores the click of a cancelled drag however long the button stays held, and takes the next one", () => {
    vi.useFakeTimers();
    const onReorder = vi.fn();
    const onFold = vi.fn();
    render(
      <SectionDragHarness
        keys={["a", "b"]}
        onReorder={onReorder}
        onFold={onFold}
      />,
    );
    const header = screen.getByTestId("task-list-section-header-a");
    const press = { button: 0, isPrimary: true, pointerId: 1, clientY: 10 };
    fireEvent.pointerDown(header, press);
    fireEvent.pointerMove(window, { pointerId: 1, clientY: 40 });
    fireEvent.keyDown(window, { key: "Escape" });
    vi.advanceTimersByTime(5_000);
    fireEvent.pointerUp(header, { pointerId: 1, clientY: 10 });
    fireEvent.click(header);
    expect(onFold).not.toHaveBeenCalled();
    expect(onReorder).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    fireEvent.pointerDown(header, press);
    fireEvent.pointerUp(header, { pointerId: 1, clientY: 10 });
    fireEvent.click(header);
    expect(onFold).toHaveBeenCalledTimes(1);
  });
});
