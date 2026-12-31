import { act, fireEvent } from "@testing-library/react";
import { vi } from "vitest";

/**
 * Selects all of `node` inside `container`, raising no mouse event, as a
 * phone's long press does. Restore the mocks with `vi.restoreAllMocks`.
 */
export function selectForQuote(node: Node, container: Element): void {
  // jsdom has no layout; the button only shows for a paintable selection.
  const line = new DOMRect(10, 20, 120, 18);
  vi.spyOn(Range.prototype, "getBoundingClientRect").mockReturnValue(line);
  vi.spyOn(Range.prototype, "getClientRects").mockReturnValue(
    Object.assign([line], { item: (i: number) => (i === 0 ? line : null) }),
  );
  vi.spyOn(container, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 640, 480),
  );
  const range = document.createRange();
  range.selectNodeContents(node);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
}

/**
 * Selects all of `node` and releases the mouse over `container`, as a drag to
 * quote does. Needs fake timers; restore the mocks with `vi.restoreAllMocks`.
 */
export function selectToQuote(node: Node, container: Element): void {
  selectForQuote(node, container);
  fireEvent.mouseUp(container);
  act(() => {
    vi.advanceTimersToNextFrame();
  });
}
