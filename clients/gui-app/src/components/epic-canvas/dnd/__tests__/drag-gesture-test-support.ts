import { fireEvent } from "@testing-library/react";
import { vi } from "vitest";
import { EPIC_CANVAS_DRAG_ACTIVATION_DISTANCE } from "@/components/epic-canvas/dnd/epic-canvas-pointer-sensor";

/**
 * A mouse press on `source` that moves past the drag distance and is released
 * on `releaseOn`, with the click a browser then fires: on the closest element
 * holding both. Call it on real timers.
 */
export function dragWithMouse(source: Element, releaseOn: Element): void {
  const press = {
    pointerType: "mouse",
    isPrimary: true,
    button: 0,
    clientX: 0,
    clientY: 0,
  };
  const moved = {
    ...press,
    clientY: EPIC_CANVAS_DRAG_ACTIVATION_DISTANCE * 4,
  };
  // Found before the gesture, which may unmount `source`.
  const clickTarget = closestAncestorOfBoth(source, releaseOn);
  fireEvent.pointerDown(source, press);
  fireEvent.mouseDown(source, press);
  fireEvent.pointerMove(document, moved);
  // A started drag makes dnd-kit stop every click on the document until a timer
  // its release schedules. Run that here, so it cannot swallow a later click.
  vi.useFakeTimers();
  fireEvent.pointerUp(releaseOn, moved);
  fireEvent.mouseUp(releaseOn, moved);
  fireEvent.click(clickTarget, { ...moved, detail: 1 });
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
}

function closestAncestorOfBoth(first: Element, second: Element): Element {
  let ancestor: Element | null = first;
  while (ancestor !== null && !ancestor.contains(second)) {
    ancestor = ancestor.parentElement;
  }
  if (ancestor === null) throw new Error("the two elements share no ancestor");
  return ancestor;
}
