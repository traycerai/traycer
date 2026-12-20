import { useState, type PointerEvent } from "react";
import type { SideRowFrame } from "./side-tab-row";

/**
 * A finger held on a row, from its touch down to its lift or cancel. The row
 * carries it as `data-touch-pressed`, which brings a read name to full
 * strength as hover does for a pointer: a touch has no hover, and Chromium
 * does not apply `:active` when a touch starts. Each handler calls the
 * element's own first.
 */
export function useTouchPress(own: SideRowFrame): {
  readonly "data-touch-pressed": true | undefined;
  readonly onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
  readonly onPointerUp: (event: PointerEvent<HTMLDivElement>) => void;
  readonly onPointerCancel: (event: PointerEvent<HTMLDivElement>) => void;
} {
  const [pressed, setPressed] = useState(false);
  return {
    "data-touch-pressed": pressed ? true : undefined,
    onPointerDown: (event) => {
      own.onPointerDown?.(event);
      if (event.pointerType === "touch") setPressed(true);
    },
    onPointerUp: (event) => {
      own.onPointerUp?.(event);
      setPressed(false);
    },
    onPointerCancel: (event) => {
      own.onPointerCancel?.(event);
      setPressed(false);
    },
  };
}
