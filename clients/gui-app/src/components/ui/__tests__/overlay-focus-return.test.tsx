import { useState } from "react";
import { flushSync } from "react-dom";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PaneFocusProbeContext } from "@/components/epic-tabs/pane-visibility-context";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import {
  hasPrimaryFocusIntent,
  requestPrimaryFocus,
  resetPrimaryFocusCoordinatorForTests,
} from "@/lib/focus/primary-focus-coordinator";

afterEach(() => {
  cleanup();
  resetPrimaryFocusCoordinatorForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function ProgrammaticDialog({
  onCloseAutoFocus,
}: {
  readonly onCloseAutoFocus: ((event: Event) => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <input aria-label="Page search" />
      <button type="button" onClick={() => setOpen(true)}>
        Open programmatically
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
          <DialogTitle>Dialog title</DialogTitle>
          <button type="button">Dialog action</button>
        </DialogContent>
      </Dialog>
    </>
  );
}

function closeDialog(method: "Escape" | "close button"): void {
  if (method === "Escape") {
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    return;
  }
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
}

function TileOpenerDialog({
  removeLayerWithOpener,
  removePaneWithOpener,
  includeActivePaneFallback,
}: {
  readonly removeLayerWithOpener: boolean;
  readonly removePaneWithOpener: boolean;
  readonly includeActivePaneFallback: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [showOpener, setShowOpener] = useState(true);
  const [showLayer, setShowLayer] = useState(true);
  const [showPane, setShowPane] = useState(true);
  return (
    <>
      {showPane ? (
        <div data-testid="tab-group" data-group-id="pane-1" tabIndex={-1}>
          {showLayer ? (
            <div
              data-testid="pane-tab-layer"
              data-tab-instance-id="tile-1"
              tabIndex={-1}
            >
              {showOpener ? <input aria-label="Page search" /> : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {includeActivePaneFallback ? (
        <>
          <div
            data-surface-ref="unfocused"
            data-visible="true"
            data-focused="false"
          >
            <div data-testid="tab-group" data-active="true" tabIndex={-1}>
              <div
                data-testid="pane-tab-layer"
                data-selected="true"
                tabIndex={-1}
              />
            </div>
          </div>
          <div
            data-surface-ref="focused"
            data-visible="true"
            data-focused="true"
          >
            <div data-testid="tab-group" data-active="true" tabIndex={-1}>
              <div
                data-testid="pane-tab-layer"
                data-selected="true"
                tabIndex={-1}
              />
            </div>
          </div>
        </>
      ) : null}
      <button type="button" onClick={() => setOpen(true)}>
        Open programmatically
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>Dialog title</DialogTitle>
          <button
            type="button"
            onClick={() => {
              setShowOpener(false);
              if (removeLayerWithOpener) setShowLayer(false);
              if (removePaneWithOpener) setShowPane(false);
            }}
          >
            Remove opener
          </button>
        </DialogContent>
      </Dialog>
    </>
  );
}

function ReopenableDialog({
  withTrigger,
  onCloseAutoFocus,
  includeOpenerField,
}: {
  readonly withTrigger: boolean;
  readonly onCloseAutoFocus: ((event: Event) => void) | undefined;
  readonly includeOpenerField: boolean;
}) {
  const [open, updateOpen] = useState(false);
  return (
    <>
      {includeOpenerField ? <input aria-label="Page search" /> : null}
      <Dialog open={open} onOpenChange={updateOpen}>
        {withTrigger ? (
          <DialogTrigger>Dialog trigger</DialogTrigger>
        ) : (
          <button type="button" onClick={() => updateOpen(true)}>
            Open programmatically
          </button>
        )}
        <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
          <DialogTitle>Dialog title</DialogTitle>
          <button
            type="button"
            onClick={() => {
              flushSync(() => updateOpen(false));
              flushSync(() => updateOpen(true));
            }}
          >
            Close and reopen
          </button>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * Closes with Escape and runs the close to its end on a fake clock: Radix's
 * restore runs in a `setTimeout(0)` and the focus return in a microtask after it.
 */
async function closeAndSettle(): Promise<void> {
  vi.useFakeTimers();
  closeDialog("Escape");
  await settleFocusStep();
}

async function settleFocusStep(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
    await Promise.resolve();
  });
}

async function closeAfterRemovingOpener(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "Remove opener" }));
  await closeAndSettle();
}

describe("overlay focus return", () => {
  it.each(["Escape", "close button"] as const)(
    "returns focus to the opener when a trigger-less dialog closes by %s",
    async (method) => {
      render(<ProgrammaticDialog onCloseAutoFocus={undefined} />);
      const opener = screen.getByRole("textbox", { name: "Page search" });
      opener.focus();
      fireEvent.click(
        screen.getByRole("button", { name: "Open programmatically" }),
      );
      await screen.findByRole("dialog", { name: "Dialog title" });

      closeDialog(method);

      await waitFor(() => {
        expect(document.activeElement).toBe(opener);
      });
    },
  );

  it("keeps Radix trigger focus when the dialog also had an outside opener", async () => {
    function TriggeredDialog() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <input aria-label="Page search" />
          <button type="button" onClick={() => setOpen(true)}>
            Open programmatically
          </button>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger>Dialog trigger</DialogTrigger>
            <DialogContent>
              <DialogTitle>Dialog title</DialogTitle>
            </DialogContent>
          </Dialog>
        </>
      );
    }

    render(<TriggeredDialog />);
    const opener = screen.getByRole("textbox", { name: "Page search" });
    opener.focus();
    fireEvent.click(
      screen.getByRole("button", { name: "Open programmatically" }),
    );
    await screen.findByRole("dialog", { name: "Dialog title" });
    closeDialog("Escape");

    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Dialog trigger" }),
      );
    });
  });

  it("honors a caller close-autofocus handler that prevents focus return", async () => {
    const onCloseAutoFocus = vi.fn((event: Event) => event.preventDefault());

    render(<ProgrammaticDialog onCloseAutoFocus={onCloseAutoFocus} />);
    const opener = screen.getByRole("textbox", { name: "Page search" });
    opener.focus();
    fireEvent.click(
      screen.getByRole("button", { name: "Open programmatically" }),
    );
    await screen.findByRole("dialog", { name: "Dialog title" });
    await closeAndSettle();

    expect(onCloseAutoFocus).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(document.body);
  });

  it("leaves focus to a primary-focus request still waiting to place it", async () => {
    render(<ProgrammaticDialog onCloseAutoFocus={undefined} />);
    const opener = screen.getByRole("textbox", { name: "Page search" });
    opener.focus();
    fireEvent.click(
      screen.getByRole("button", { name: "Open programmatically" }),
    );
    await screen.findByRole("dialog", { name: "Dialog title" });
    // What the dialog's action asked for: a composer that has not mounted yet.
    requestPrimaryFocus({ kind: "composer", surfaceId: "new-channel" });

    await closeAndSettle();

    expect(document.activeElement).toBe(document.body);
    expect(hasPrimaryFocusIntent(() => true)).toBe(true);
  });

  it("returns focus to the first opener after a dialog that another dialog's command opened", async () => {
    function ChainedDialogs() {
      const [first, setFirst] = useState(false);
      const [second, setSecond] = useState(false);
      return (
        <>
          <input aria-label="Page search" />
          <button type="button" onClick={() => setFirst(true)}>
            Open programmatically
          </button>
          <Dialog open={first} onOpenChange={setFirst}>
            <DialogContent>
              <DialogTitle>Palette</DialogTitle>
              <button
                type="button"
                onClick={() => {
                  setFirst(false);
                  setSecond(true);
                }}
              >
                Report issue
              </button>
            </DialogContent>
          </Dialog>
          <Dialog open={second} onOpenChange={setSecond}>
            <DialogContent>
              <DialogTitle>Report</DialogTitle>
              <button type="button">Send</button>
            </DialogContent>
          </Dialog>
        </>
      );
    }

    render(<ChainedDialogs />);
    const opener = screen.getByRole("textbox", { name: "Page search" });
    opener.focus();
    fireEvent.click(
      screen.getByRole("button", { name: "Open programmatically" }),
    );
    const palette = await screen.findByRole("dialog", { name: "Palette" });
    within(palette).getByRole("button", { name: "Report issue" }).focus();
    fireEvent.click(
      within(palette).getByRole("button", { name: "Report issue" }),
    );
    const report = await screen.findByRole("dialog", { name: "Report" });
    await waitFor(() => {
      expect(report.contains(document.activeElement)).toBe(true);
    });

    fireEvent.keyDown(report, { key: "Escape" });

    await waitFor(() => {
      expect(document.activeElement).toBe(opener);
    });
  });

  it("does not restore focus when the closing dialog belongs to an unfocused pane", async () => {
    let paneFocused = true;
    render(
      <PaneFocusProbeContext.Provider value={() => paneFocused}>
        <ProgrammaticDialog onCloseAutoFocus={undefined} />
      </PaneFocusProbeContext.Provider>,
    );
    const opener = screen.getByRole("textbox", { name: "Page search" });
    opener.focus();
    fireEvent.click(
      screen.getByRole("button", { name: "Open programmatically" }),
    );
    await screen.findByRole("dialog", { name: "Dialog title" });
    paneFocused = false;
    await closeAndSettle();

    expect(document.activeElement).toBe(document.body);
  });

  it("does not focus an opener that was removed while the dialog was open", async () => {
    function RemovableOpenerDialog() {
      const [open, setOpen] = useState(false);
      const [showOpener, setShowOpener] = useState(true);
      return (
        <>
          {showOpener ? <input aria-label="Page search" /> : null}
          <button type="button" onClick={() => setOpen(true)}>
            Open programmatically
          </button>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent>
              <DialogTitle>Dialog title</DialogTitle>
              <button type="button" onClick={() => setShowOpener(false)}>
                Remove opener
              </button>
            </DialogContent>
          </Dialog>
        </>
      );
    }

    render(<RemovableOpenerDialog />);
    const opener = screen.getByRole("textbox", { name: "Page search" });
    const focus = vi.spyOn(opener, "focus");
    opener.focus();
    focus.mockClear();
    fireEvent.click(
      screen.getByRole("button", { name: "Open programmatically" }),
    );
    await screen.findByRole("dialog", { name: "Dialog title" });
    fireEvent.click(screen.getByRole("button", { name: "Remove opener" }));
    await closeAndSettle();

    expect(document.activeElement).toBe(document.body);
    expect(focus).not.toHaveBeenCalled();
  });

  it("keeps its return place when the same dialog reopens before close autofocus runs", async () => {
    render(
      <ReopenableDialog
        withTrigger={false}
        onCloseAutoFocus={undefined}
        includeOpenerField
      />,
    );
    const opener = screen.getByRole("textbox", { name: "Page search" });
    opener.focus();
    fireEvent.click(
      screen.getByRole("button", { name: "Open programmatically" }),
    );
    await screen.findByRole("dialog", { name: "Dialog title" });

    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: "Close and reopen" }));
    const reopenedDialog = screen.getByRole("dialog", { name: "Dialog title" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
      await Promise.resolve();
    });
    expect(reopenedDialog.contains(document.activeElement)).toBe(true);

    await closeAndSettle();

    expect(document.activeElement).toBe(opener);
  });

  it("skips the caller close handler for a superseded close", async () => {
    vi.useFakeTimers();
    const onCloseAutoFocus = vi.fn();
    render(
      <ReopenableDialog
        withTrigger={false}
        onCloseAutoFocus={onCloseAutoFocus}
        includeOpenerField={false}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Open programmatically" }),
    );
    screen.getByRole("dialog", { name: "Dialog title" });
    await settleFocusStep();

    fireEvent.click(screen.getByRole("button", { name: "Close and reopen" }));
    screen.getByRole("dialog", { name: "Dialog title" });
    await settleFocusStep();
    expect(onCloseAutoFocus).not.toHaveBeenCalled();

    closeDialog("Escape");
    await settleFocusStep();

    expect(onCloseAutoFocus).toHaveBeenCalledOnce();
  });

  it("does not restore trigger focus for a superseded close", async () => {
    vi.useFakeTimers();
    render(
      <ReopenableDialog
        withTrigger
        onCloseAutoFocus={undefined}
        includeOpenerField={false}
      />,
    );
    const trigger = screen.getByRole("button", { name: "Dialog trigger" });
    trigger.focus();
    fireEvent.click(trigger);
    await settleFocusStep();
    const triggerFocus = vi.spyOn(trigger, "focus");
    triggerFocus.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "Close and reopen" }));
    const reopenedDialog = screen.getByRole("dialog", { name: "Dialog title" });
    await settleFocusStep();
    expect(reopenedDialog.contains(document.activeElement)).toBe(true);
    expect(triggerFocus).not.toHaveBeenCalled();

    closeDialog("Escape");
    await settleFocusStep();

    expect(document.activeElement).toBe(trigger);
  });

  it("falls back to the tile layer when its focused opener is removed", async () => {
    render(
      <TileOpenerDialog
        removeLayerWithOpener={false}
        removePaneWithOpener={false}
        includeActivePaneFallback={false}
      />,
    );
    const opener = screen.getByRole("textbox", { name: "Page search" });
    opener.focus();
    fireEvent.click(
      screen.getByRole("button", { name: "Open programmatically" }),
    );
    await screen.findByRole("dialog", { name: "Dialog title" });
    const tileLayer = screen.getByTestId("pane-tab-layer");

    await closeAfterRemovingOpener();

    expect(document.activeElement).toBe(tileLayer);
  });

  it("falls back to the pane root when the focused opener and tile are removed", async () => {
    render(
      <TileOpenerDialog
        removeLayerWithOpener
        removePaneWithOpener={false}
        includeActivePaneFallback={false}
      />,
    );
    const opener = screen.getByRole("textbox", { name: "Page search" });
    opener.focus();
    fireEvent.click(
      screen.getByRole("button", { name: "Open programmatically" }),
    );
    await screen.findByRole("dialog", { name: "Dialog title" });
    const pane = screen.getByTestId("tab-group");

    await closeAfterRemovingOpener();

    expect(document.activeElement).toBe(pane);
  });

  it("falls back to the selected layer in the active pane when the opener chain is removed", async () => {
    render(
      <TileOpenerDialog
        removeLayerWithOpener
        removePaneWithOpener
        includeActivePaneFallback
      />,
    );
    const opener = screen.getByRole("textbox", { name: "Page search" });
    opener.focus();
    fireEvent.click(
      screen.getByRole("button", { name: "Open programmatically" }),
    );
    await screen.findByRole("dialog", { name: "Dialog title" });
    await closeAfterRemovingOpener();

    expect(document.activeElement).toBe(
      document.querySelector(
        '[data-surface-ref="focused"][data-visible="true"] [data-testid="tab-group"][data-active="true"] [data-testid="pane-tab-layer"][data-selected="true"]',
      ),
    );
  });

  it.each([
    { parked: false, expectedTarget: "the hosted page" },
    {
      parked: true,
      expectedTarget: "the tile layer when the hosted page is parked",
    },
  ])("returns focus to $expectedTarget", async ({ parked }) => {
    function HostedTileDialog() {
      const [open, setOpen] = useState(false);
      const [isParked, setParked] = useState(false);
      return (
        <>
          <div data-testid="tab-group" data-group-id="pane-1" tabIndex={-1}>
            <div
              data-testid="pane-tab-layer"
              data-tab-instance-id="tile-1"
              tabIndex={-1}
            />
          </div>
          <div
            data-hosted-tile-instance-id="tile-1"
            data-hosted-canvas-pane-id="pane-1"
            data-hosted-view-tab-id="view-1"
            aria-hidden={isParked ? "true" : undefined}
          >
            <input aria-label="Hosted page" />
          </div>
          <button type="button" onClick={() => setOpen(true)}>
            Open programmatically
          </button>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent>
              <DialogTitle>Dialog title</DialogTitle>
              <button type="button" onClick={() => setParked(true)}>
                Park hosted page
              </button>
            </DialogContent>
          </Dialog>
        </>
      );
    }

    render(<HostedTileDialog />);
    const hostedPage = screen.getByRole("textbox", { name: "Hosted page" });
    hostedPage.focus();
    fireEvent.click(
      screen.getByRole("button", { name: "Open programmatically" }),
    );
    await screen.findByRole("dialog", { name: "Dialog title" });
    if (parked) {
      fireEvent.click(screen.getByRole("button", { name: "Park hosted page" }));
    }
    await closeAndSettle();

    expect(document.activeElement).toBe(
      parked ? screen.getByTestId("pane-tab-layer") : hostedPage,
    );
  });

  it("returns focus after a trigger-less sheet closes", async () => {
    function ProgrammaticSheet() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <input aria-label="Page search" />
          <button type="button" onClick={() => setOpen(true)}>
            Open sheet
          </button>
          <Sheet open={open} onOpenChange={setOpen}>
            <SheetContent>
              <SheetTitle>Sheet title</SheetTitle>
            </SheetContent>
          </Sheet>
        </>
      );
    }

    render(<ProgrammaticSheet />);
    const opener = screen.getByRole("textbox", { name: "Page search" });
    opener.focus();
    fireEvent.click(screen.getByRole("button", { name: "Open sheet" }));
    await screen.findByRole("dialog", { name: "Sheet title" });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

    await waitFor(() => {
      expect(document.activeElement).toBe(opener);
    });
  });

  it("returns focus after a trigger-less drawer closes", async () => {
    function ProgrammaticDrawer() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <input aria-label="Page search" />
          <button type="button" onClick={() => setOpen(true)}>
            Open drawer
          </button>
          <Drawer open={open} onOpenChange={setOpen}>
            <DrawerContent>
              <DrawerTitle>Drawer title</DrawerTitle>
              <input aria-label="Drawer search" />
            </DrawerContent>
          </Drawer>
        </>
      );
    }

    render(<ProgrammaticDrawer />);
    const opener = screen.getByRole("textbox", { name: "Page search" });
    opener.focus();
    fireEvent.click(screen.getByRole("button", { name: "Open drawer" }));
    await screen.findByRole("dialog", { name: "Drawer title" });
    screen.getByRole("textbox", { name: "Drawer search" }).focus();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

    await waitFor(() => {
      expect(document.activeElement).toBe(opener);
    });
  });
});
