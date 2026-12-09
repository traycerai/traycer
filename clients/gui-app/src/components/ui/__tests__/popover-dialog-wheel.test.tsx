import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { DialogOverlayBoundaryContext } from "@/providers/dialog-overlay-boundary-context";

/**
 * The New Conversation modal's shape: the body holding the popover is a React
 * SIBLING of the dialog, so the dialog's scroll lock never sees its wheel
 * events through React and judges them by DOM position alone.
 */
function PopoverBesideModalDialog(): ReactNode {
  const [boundary, setBoundary] = useState<HTMLDivElement | null>(null);
  return (
    <>
      <Dialog open>
        <DialogContent ref={setBoundary}>
          <DialogTitle>Dialog</DialogTitle>
          <DialogDescription>Holds a popover</DialogDescription>
        </DialogContent>
      </Dialog>
      {boundary === null
        ? null
        : createPortal(
            <DialogOverlayBoundaryContext.Provider value={boundary}>
              <Popover open>
                <PopoverTrigger>Pick</PopoverTrigger>
                <PopoverContent layout="bare">
                  <div data-testid="popover-list" style={{ overflowY: "auto" }}>
                    Rows
                  </div>
                </PopoverContent>
              </Popover>
            </DialogOverlayBoundaryContext.Provider>,
            boundary,
          )}
    </>
  );
}

/** A wheel over `element` with room to scroll down, as the dialog's lock reads it. */
function wheelOver(element: HTMLElement): WheelEvent {
  Object.defineProperty(element, "scrollHeight", {
    configurable: true,
    value: 400,
  });
  Object.defineProperty(element, "clientHeight", {
    configurable: true,
    value: 100,
  });
  const event = new WheelEvent("wheel", {
    deltaY: 40,
    bubbles: true,
    cancelable: true,
  });
  element.dispatchEvent(event);
  return event;
}

afterEach(cleanup);

describe("PopoverContent inside a modal dialog", () => {
  it("lets the wheel scroll the popover's list past the dialog's scroll lock", async () => {
    render(<PopoverBesideModalDialog />);
    const list = await screen.findByTestId("popover-list");
    const outside = document.createElement("div");
    outside.style.overflowY = "auto";
    document.body.append(outside);

    // The lock is live: the same wheel outside the dialog is cancelled.
    expect(wheelOver(outside).defaultPrevented).toBe(true);
    expect(wheelOver(list).defaultPrevented).toBe(false);
  });
});
