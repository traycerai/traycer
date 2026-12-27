import { act } from "@testing-library/react";
import { onTestFinished, vi } from "vitest";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";

/** For the rest of this test the page paints when it says {@link paintFrame},
 * and all that is drawn can be seen then. jsdom does neither. */
export function installTilePaint(): void {
  vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
  Object.defineProperty(Element.prototype, "checkVisibility", {
    configurable: true,
    value: () => true,
  });
  onTestFinished(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(Element.prototype, "checkVisibility");
  });
}

export function paintFrame(): void {
  act(() => DeliverableResizeObserver.deliver());
}
