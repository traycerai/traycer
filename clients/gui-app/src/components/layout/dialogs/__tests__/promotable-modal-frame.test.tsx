import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Dialog as DialogPrimitive } from "radix-ui";
import { PromotableModalFrame } from "@/components/layout/dialogs/promotable-modal-frame";
import { useTitleBarDragStore } from "@/stores/layout/title-bar-drag-store";

// The guard's pure decision functions (`interactionStartedOnOverlay` +
// `dialogContentInertToPointer`) are unit-tested in `dialog-outside-guard.test.ts`.
// jsdom does not drive Radix's `DismissableLayer` pointer-down-outside path (no
// pointer-events hit-testing, no deferred dismissable-surface click sequencing),
// so the real "click out of the open dropdown closes the whole modal" flow can't
// be reproduced here by dispatching a `pointerdown` - a bare unguarded dialog
// does NOT dismiss on `fireEvent.pointerDown` in jsdom either. This file only
// exercises the wiring via Escape, which jsdom DOES drive end-to-end.

describe("PromotableModalFrame", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  function renderFrame(
    onOpenChange: (open: boolean) => void,
    headerActions: ReactNode,
    onPromote: () => void,
  ): void {
    render(
      <DialogPrimitive.Root open onOpenChange={onOpenChange}>
        <PromotableModalFrame
          icon={<span data-testid="icon" />}
          title="Settings"
          contentClassName="h-[80vh] w-[80vw]"
          dataAttributes={{}}
          headerActions={headerActions}
          promote={{
            ariaLabel: "Open Settings as a tab",
            testId: "promote",
            onPromote,
          }}
          closeTestId="close"
          onClose={() => {}}
          onEscapeKeyDown={() => {}}
          focusOnOpen
        >
          <div data-testid="modal-body">body</div>
        </PromotableModalFrame>
      </DialogPrimitive.Root>,
    );
  }

  it("renders the framed chrome (title + close) around its body", () => {
    renderFrame(vi.fn(), null, vi.fn());
    screen.getByText("Settings");
    screen.getByTestId("close");
    screen.getByTestId("modal-body");
  });

  it("draws no promotion button when the surface has no tab", () => {
    render(
      <DialogPrimitive.Root open>
        <PromotableModalFrame
          icon={null}
          title="History"
          contentClassName="h-1/2 w-1/2"
          dataAttributes={{}}
          headerActions={null}
          promote={null}
          closeTestId="close"
          onClose={() => {}}
          onEscapeKeyDown={() => {}}
          focusOnOpen
        >
          <div>history</div>
        </PromotableModalFrame>
      </DialogPrimitive.Root>,
    );
    expect(
      screen.queryByRole("button", { name: "Open Settings as a tab" }),
    ).toBeNull();
    screen.getByTestId("close");
  });

  it("opens Settings as a tab from the title bar", () => {
    const onPromote = vi.fn();
    renderFrame(vi.fn(), null, onPromote);

    const promote = screen.getByRole("button", {
      name: "Open Settings as a tab",
    });
    expect(promote.getAttribute("data-testid")).toBe("promote");
    expect(promote.classList.contains("max-md:hidden")).toBe(true);
    expect(promote.compareDocumentPosition(screen.getByTestId("close"))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    fireEvent.click(promote);
    expect(onPromote).toHaveBeenCalledOnce();
  });

  it("places its header actions in the title bar before Promote and Close", () => {
    renderFrame(vi.fn(), <button data-testid="header-action" />, vi.fn());

    const action = screen.getByTestId("header-action");
    const order = (other: HTMLElement): number =>
      action.compareDocumentPosition(other);
    expect(action.closest("header")).not.toBeNull();
    expect(order(screen.getByTestId("promote"))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(order(screen.getByTestId("close"))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  // The frame lies over the side strip's and header's window-drag regions,
  // which Electron resolves before the DOM: without a suppressor the frame's
  // bottom-left corner (Settings' Host rows) took no clicks.
  it("suppresses the window drag regions for exactly as long as it is up", () => {
    expect(useTitleBarDragStore.getState().suppressors.size).toBe(0);
    renderFrame(vi.fn(), null, vi.fn());
    expect(useTitleBarDragStore.getState().suppressors.size).toBe(1);
    cleanup();
    expect(useTitleBarDragStore.getState().suppressors.size).toBe(0);
  });

  it("still closes on Escape (Escape is deliberately NOT guarded)", async () => {
    const onOpenChange = vi.fn();
    vi.useFakeTimers();
    renderFrame(onOpenChange, null, vi.fn());
    await settle();

    fireEvent.keyDown(document.body, { key: "Escape" });

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  /** Opened from code, never from a trigger: how Settings and History open. */
  function ControlledFrame(): ReactNode {
    const [open, updateOpen] = useState(false);
    const [modal, updateModal] = useState(true);
    return (
      <>
        <input aria-label="Page search" />
        <button type="button" onClick={() => updateOpen(true)}>
          Open frame programmatically
        </button>
        <DialogPrimitive.Root
          open={open}
          onOpenChange={updateOpen}
          modal={modal}
        >
          <PromotableModalFrame
            icon={<span data-testid="icon" />}
            title="Settings"
            contentClassName="h-[80vh] w-[80vw]"
            dataAttributes={{}}
            headerActions={
              <>
                <button type="button" onClick={() => updateModal(false)}>
                  Set nonmodal
                </button>
                <button type="button" onClick={() => updateModal(true)}>
                  Set modal
                </button>
              </>
            }
            promote={{
              ariaLabel: "Open Settings as a tab",
              testId: "promote",
              onPromote: () => {},
            }}
            closeTestId="close"
            onClose={() => {}}
            onEscapeKeyDown={() => {}}
            focusOnOpen
          >
            <div data-testid="modal-body">body</div>
          </PromotableModalFrame>
        </DialogPrimitive.Root>
      </>
    );
  }

  async function settle(): Promise<void> {
    await act(async () => {
      await vi.runAllTimersAsync();
    });
  }

  async function openFromField(): Promise<HTMLElement> {
    vi.useFakeTimers();
    render(<ControlledFrame />);
    const opener = screen.getByRole("textbox", { name: "Page search" });
    opener.focus();
    fireEvent.click(
      screen.getByRole("button", { name: "Open frame programmatically" }),
    );
    await settle();
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    expect(dialog.contains(document.activeElement)).toBe(true);
    return opener;
  }

  function escape(): void {
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Settings" }), {
      key: "Escape",
    });
  }

  it("returns focus to the field that was focused before a trigger-less frame opened", async () => {
    const opener = await openFromField();

    escape();
    await settle();

    expect(document.activeElement).toBe(opener);
  });

  it("keeps focus and the original return place across a modality remount", async () => {
    const opener = await openFromField();

    fireEvent.click(screen.getByRole("button", { name: "Set nonmodal" }));
    await settle();
    expect(document.activeElement).not.toBe(opener);
    fireEvent.click(screen.getByRole("button", { name: "Set modal" }));
    await settle();
    expect(document.activeElement).not.toBe(opener);

    escape();
    await settle();

    expect(document.activeElement).toBe(opener);
  });
});
