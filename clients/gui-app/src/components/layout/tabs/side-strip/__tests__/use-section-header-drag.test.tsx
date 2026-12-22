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
          <div
            data-testid={`task-list-section-header-${key}`}
            {...headerPointerProps(key)}
          >
            {key}
          </div>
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

afterEach(() => cleanup());

describe("useSectionHeaderDrag", () => {
  it("recomputes drop target when the scroller scrolls mid-drag (e.g. via mouse wheel)", () => {
    const onReorder = vi.fn();
    const view = render(
      <SectionDragHarness keys={["a", "b", "c"]} onReorder={onReorder} />,
    );
    // Rerender once so `scrollerRef.current` is populated in the hook.
    view.rerender(
      <SectionDragHarness keys={["a", "b", "c"]} onReorder={onReorder} />,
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
});
