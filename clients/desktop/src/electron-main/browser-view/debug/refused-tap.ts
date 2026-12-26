import type { DesktopTouchInput } from "./desktop-touch-frames";
import {
  LONG_PRESS_DELAY_MS,
  LONG_PRESS_SLOP_DIP,
} from "./desktop-touch-gestures";

/** Where a tap the window's touch kept out is clicked instead. */
export interface RefusedTapClick {
  readonly x: number;
  readonly y: number;
  /** The input reset count the finger landed under. */
  readonly issuedAt: number;
  /** The original press must still be valid when the click goes out. */
  readonly refusal: () => string | null;
}

interface HeldFinger extends RefusedTapClick {
  readonly id: number;
  readonly seconds: number;
}

/**
 * A lone finger that another tab keeps out of its window's touch, held here
 * with nothing sent to the page. A mouse press is no part of Chromium's touch,
 * so a finger that only taps is clicked. Any other is refused.
 */
export class RefusedTap {
  private finger: HeldFinger | null = null;
  private click: RefusedTapClick | null = null;

  /** Whether the finger is held: one whose lift can be timed. */
  hold(
    input: DesktopTouchInput,
    seconds: number | null,
    issuedAt: number,
    refusal: () => string | null,
  ): boolean {
    const [point, another] = input.touchPoints;
    if (point === undefined || another !== undefined || seconds === null)
      return false;
    this.finger = {
      id: point.id,
      x: point.x,
      y: point.y,
      seconds,
      issuedAt,
      refusal,
    };
    return true;
  }

  /** What a step means for the held finger: "none" is a step like any other. */
  take(
    input: DesktopTouchInput,
    seconds: number | null,
  ): "none" | "kept" | "refused" {
    const finger = this.finger;
    if (finger === null) return "none";
    if (input.type === "touchStart" && input.touchPoints.length === 1) {
      this.finger = null;
      return "none";
    }
    const moved = input.touchPoints.some(
      ({ id, x, y }) =>
        id === finger.id &&
        Math.hypot(x - finger.x, y - finger.y) > LONG_PRESS_SLOP_DIP,
    );
    if (input.type === "touchMove" && !moved) return "kept";
    this.finger = null;
    if (input.type === "touchStart" || input.type === "touchMove")
      return "refused";
    if (
      input.type === "touchEnd" &&
      !moved &&
      seconds !== null &&
      (seconds - finger.seconds) * 1000 < LONG_PRESS_DELAY_MS
    )
      this.click = {
        x: finger.x,
        y: finger.y,
        issuedAt: finger.issuedAt,
        refusal: finger.refusal,
      };
    return "kept";
  }

  takeClick(): RefusedTapClick | null {
    const click = this.click;
    this.click = null;
    return click;
  }

  /** The page the finger was on is gone. */
  forget(): void {
    this.finger = null;
    this.click = null;
  }
}
