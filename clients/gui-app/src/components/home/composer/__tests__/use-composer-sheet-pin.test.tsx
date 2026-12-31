import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";

import { useComposerSheetPin } from "../use-composer-sheet-pin";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Sheet({
  expanded,
  slotKey,
}: {
  readonly expanded: boolean;
  readonly slotKey: string;
}): ReactNode {
  const { slotRef, sheetRef } = useComposerSheetPin(expanded);
  return (
    <div data-testid="origin">
      {expanded ? (
        <div key={slotKey} ref={slotRef} data-testid={slotKey} />
      ) : null}
      <div ref={sheetRef} data-testid="sheet" />
    </div>
  );
}

it("gives the open sheet its slot's box, and takes it back on collapse", () => {
  // jsdom lays nothing out, so the geometry is supplied.
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(
    () => screen.getByTestId("origin"),
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      return this.dataset.testid === "slot"
        ? new DOMRect(16, 50, 370, 700)
        : new DOMRect(12, 600, 0, 0);
    },
  );

  const view = render(<Sheet expanded slotKey="slot" />);
  const { style } = screen.getByTestId("sheet");
  expect(style.cssText).toBe(
    "left: 4px; top: max(-550px, var(--composer-sheet-top, -550px)); width: 370px; bottom: -150px;",
  );

  view.rerender(<Sheet expanded={false} slotKey="slot" />);
  expect(style.cssText).toBe("");
});

it("rebinds pinning when the slot element is replaced while expanded", () => {
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(
    () => screen.getByTestId("origin"),
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this.dataset.testid === "desktop-slot") {
        return new DOMRect(80, 20, 820, 700);
      }
      if (this.dataset.testid === "phone-slot") {
        return new DOMRect(16, 50, 370, 680);
      }
      return new DOMRect(12, 600, 0, 0);
    },
  );

  const view = render(<Sheet expanded slotKey="desktop-slot" />);
  const { style } = screen.getByTestId("sheet");
  expect(style.width).toBe("820px");
  expect(style.left).toBe("68px");

  view.rerender(<Sheet expanded slotKey="phone-slot" />);
  expect(style.width).toBe("370px");
  expect(style.left).toBe("4px");
});
