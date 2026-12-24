import { vi } from "vitest";

export interface TouchPoint {
  readonly identifier: number;
  readonly clientX: number;
  readonly clientY: number;
}

function touchList(
  points: readonly TouchPoint[],
): readonly TouchPoint[] & { item(index: number): TouchPoint | null } {
  return Object.assign([...points], {
    item: (index: number): TouchPoint | null => points[index] ?? null,
  });
}

interface TouchDispatch {
  readonly type: "touchstart" | "touchend" | "touchcancel";
  readonly down: readonly TouchPoint[];
  readonly changed: TouchPoint;
  readonly cancelable: boolean;
}

function dispatchTouch(target: Element, touch: TouchDispatch): boolean {
  const event = new Event(touch.type, {
    bubbles: true,
    cancelable: touch.cancelable,
  });
  Object.defineProperty(event, "touches", { value: touchList(touch.down) });
  // Each helper's fingers are all on `target`, so those down are its own.
  Object.defineProperty(event, "targetTouches", {
    value: touchList(touch.down),
  });
  Object.defineProperty(event, "changedTouches", {
    value: touchList([touch.changed]),
  });
  return target.dispatchEvent(event);
}

/** One finger lands on `target`. Answers whether the touch start was left uncancelled. */
export function touchStartOn(target: Element, point: TouchPoint): boolean {
  return dispatchTouch(target, {
    type: "touchstart",
    down: [point],
    changed: point,
    cancelable: true,
  });
}

/** One finger lands on `target` in a touch start the engine does not let a page cancel. */
export function uncancelableTouchStartOn(
  target: Element,
  point: TouchPoint,
): boolean {
  return dispatchTouch(target, {
    type: "touchstart",
    down: [point],
    changed: point,
    cancelable: false,
  });
}

/** A second finger lands while `first` is down. */
export function secondFingerStartOn(
  target: Element,
  first: TouchPoint,
  second: TouchPoint,
): boolean {
  return dispatchTouch(target, {
    type: "touchstart",
    down: [first, second],
    changed: second,
    cancelable: true,
  });
}

/** The last finger down lifts. */
export function touchEndOn(target: Element, point: TouchPoint): void {
  dispatchTouch(target, {
    type: "touchend",
    down: [],
    changed: point,
    cancelable: true,
  });
}

/** The system takes the touch away, with `point` the finger that was down. */
export function touchCancelOn(target: Element, point: TouchPoint): void {
  dispatchTouch(target, {
    type: "touchcancel",
    down: [],
    changed: point,
    cancelable: true,
  });
}

/** One of two fingers lifts, leaving `staying` down. */
export function fingerLiftsOn(
  target: Element,
  lifting: TouchPoint,
  staying: TouchPoint,
): void {
  dispatchTouch(target, {
    type: "touchend",
    down: [staying],
    changed: lifting,
    cancelable: true,
  });
}

/** jsdom lays nothing out: gives `target` a 40 by 40 box and answers its middle. */
export function boxAround(target: Element): TouchPoint {
  vi.spyOn(target, "getBoundingClientRect").mockReturnValue(
    new DOMRect(100, 100, 40, 40),
  );
  return { identifier: 1, clientX: 120, clientY: 120 };
}

/** Another finger at the same point. */
export function secondFinger(point: TouchPoint): TouchPoint {
  return { ...point, identifier: point.identifier + 1 };
}

/** A point beside the box `boxAround` gave `target`. */
export const OUTSIDE_THE_BOX: TouchPoint = {
  identifier: 1,
  clientX: 300,
  clientY: 300,
};
