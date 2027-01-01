import { fireEvent } from "@testing-library/react";
import { vi } from "vitest";
import { EPIC_CANVAS_DRAG_ACTIVATION_DISTANCE } from "@/components/epic-canvas/dnd/epic-canvas-pointer-sensor";

const PRESS = {
  pointerId: 1,
  pointerType: "mouse",
  isPrimary: true,
  button: 0,
  clientX: 0,
  clientY: 0,
};
const MOVED = {
  ...PRESS,
  clientY: EPIC_CANVAS_DRAG_ACTIVATION_DISTANCE * 4,
};

/**
 * A mouse press on `source` that moves past the drag distance and stays held.
 * Returns the release, with the click a browser then fires: on the closest
 * element holding both. Call both on real timers.
 */
export function pickUpWithMouse(source: Element): (releaseOn: Element) => void {
  // Found before the gesture, which may unmount `source`.
  const ancestors = ancestorsOf(source);
  fireEvent.pointerDown(source, PRESS);
  fireEvent.mouseDown(source, PRESS);
  fireEvent.pointerMove(document, MOVED);
  return (releaseOn) => {
    // A started drag makes dnd-kit stop every click on the document until a
    // timer its release schedules. Run that here, so it cannot swallow a later
    // click.
    vi.useFakeTimers();
    fireEvent.pointerUp(releaseOn, MOVED);
    fireEvent.mouseUp(releaseOn, MOVED);
    const clickTarget = ancestors.find((each) => each.contains(releaseOn));
    if (clickTarget === undefined) {
      throw new Error("the two elements share no ancestor");
    }
    fireEvent.click(clickTarget, { ...MOVED, detail: 1 });
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  };
}

/** {@link pickUpWithMouse}, released on `releaseOn` at once. */
export function dragWithMouse(source: Element, releaseOn: Element): void {
  pickUpWithMouse(source)(releaseOn);
}

/** `element` and everything holding it, nearest first. */
function ancestorsOf(element: Element): ReadonlyArray<Element> {
  const parent = element.parentElement;
  return parent === null ? [element] : [element, ...ancestorsOf(parent)];
}
