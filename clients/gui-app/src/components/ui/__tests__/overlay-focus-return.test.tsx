import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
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
  onFocusReturnComplete,
}: {
  readonly onCloseAutoFocus: ((event: Event) => void) | undefined;
  readonly onFocusReturnComplete?: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <input aria-label="Page search" />
      <button type="button" onClick={() => setOpen(true)}>
        Open programmatically
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          onCloseAutoFocus={onCloseAutoFocus}
          onFocusReturnComplete={onFocusReturnComplete}
        >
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

function PaneSurface({
  surfaceRef,
  focused,
}: {
  readonly surfaceRef: string;
  readonly focused: boolean;
}) {
  return (
    <div
      data-surface-ref={surfaceRef}
      data-visible="true"
      data-focused={focused}
    >
      <div data-testid="tab-group" data-active="true" tabIndex={-1}>
        <div data-testid="pane-tab-layer" data-selected="true" tabIndex={-1} />
      </div>
    </div>
  );
}

function ActivePaneSurfaces() {
  return (
    <>
      <PaneSurface surfaceRef="unfocused" focused={false} />
      <PaneSurface surfaceRef="focused" focused />
    </>
  );
}

function UnfocusedPaneSurface() {
  return <PaneSurface surfaceRef="unfocused" focused={false} />;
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
      {includeActivePaneFallback ? <ActivePaneSurfaces /> : null}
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

/**
 * A trigger-less overlay opened by a button that names itself as the place to
 * return to, while another control holds focus (a press WebKit does not focus).
 * The button sits in a tile layer; the focused field does not.
 */
function NamedOpenerOverlay({ kind }: { readonly kind: "dialog" | "sheet" }) {
  const [open, setOpen] = useState(false);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [showOpener, setShowOpener] = useState(true);
  const title = kind === "dialog" ? "Dialog title" : "Sheet title";
  const content = (
    <>
      {kind === "dialog" ? (
        <DialogTitle>{title}</DialogTitle>
      ) : (
        <SheetTitle>{title}</SheetTitle>
      )}
      <button type="button" onClick={() => setShowOpener(false)}>
        Remove opener
      </button>
    </>
  );
  return (
    <>
      <input aria-label="Page search" />
      <div
        data-testid="pane-tab-layer"
        data-tab-instance-id="tile-1"
        tabIndex={-1}
      >
        {showOpener ? (
          <button
            type="button"
            onClick={(event) => {
              setOpener(event.currentTarget);
              setOpen(true);
            }}
          >
            Open by name
          </button>
        ) : null}
      </div>
      {kind === "dialog" ? (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent returnFocusTo={opener}>{content}</DialogContent>
        </Dialog>
      ) : (
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetContent returnFocusTo={opener}>{content}</SheetContent>
        </Sheet>
      )}
    </>
  );
}

function openNamedOpenerUnfocused(): HTMLElement {
  const focused = screen.getByRole("textbox", { name: "Page search" });
  const opener = screen.getByRole("button", { name: "Open by name" });
  focused.focus();
  expect(document.activeElement).toBe(focused);
  fireEvent.click(opener);
  return opener;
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

function HostedGuestDialog() {
  const [open, setOpen] = useState(false);
  const webviewRef = useRef<HTMLDivElement | null>(null);
  const catcherRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const webview = webviewRef.current;
    const catcher = catcherRef.current;
    if (webview === null || catcher === null) return;
    webview.tabIndex = 0;
    catcher.tabIndex = -1;
    catcher.focus = (options: FocusOptions | undefined) =>
      webview.focus(options);
  }, []);

  return (
    <>
      <div data-testid="tab-group" data-group-id="pane-1" tabIndex={-1}>
        <div
          data-testid="pane-tab-layer"
          data-tab-instance-id="tile-1"
          data-selected="true"
          tabIndex={-1}
        />
      </div>
      <div
        data-browser-guest-registration="hosted-guest"
        data-browser-guest-state="presented"
        data-hosted-tile-instance-id="tile-1"
        data-hosted-canvas-pane-id="pane-1"
        data-hosted-view-tab-id="view-1"
      >
        <div data-testid="hosted-guest-webview" ref={webviewRef} />
        <div data-testid="hosted-guest-catcher" ref={catcherRef} />
      </div>
      <button type="button" onClick={() => setOpen(true)}>
        Open hosted dialog
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>Hosted dialog</DialogTitle>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * Closes with Escape and runs the close to its end on a fake clock: Radix's
 * restore runs in a `setTimeout(0)` and the focus return in a microtask after it.
 */
async function closeAndSettle(
  method: "Escape" | "close button",
): Promise<void> {
  vi.useFakeTimers();
  closeDialog(method);
  await settleFocusStep();
}

async function settleFocusStep(): Promise<void> {
  await act(async () => {
    await vi.runAllTimersAsync();
  });
}

async function closeAfterRemovingOpener(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "Remove opener" }));
  await closeAndSettle("Escape");
}

/**
 * A dialog opened from a button inside another one. The button shows a spinner
 * while the second dialog is open, so that dialog's close removes a node from
 * the first one.
 */
function NestedOpenerDialog({
  onFocusReturnComplete,
}: {
  readonly onFocusReturnComplete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  return (
    <>
      <Dialog defaultOpen>
        <DialogContent>
          <DialogTitle>Outer dialog</DialogTitle>
          <button
            type="button"
            onClick={(event) => {
              setOpener(event.currentTarget);
              setOpen(true);
            }}
          >
            Open inner dialog
            {open ? <span data-testid="opener-spinner" /> : null}
          </button>
          <button type="button">Other control</button>
        </DialogContent>
      </Dialog>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          returnFocusTo={opener}
          onFocusReturnComplete={onFocusReturnComplete}
        >
          <DialogTitle>Inner dialog</DialogTitle>
        </DialogContent>
      </Dialog>
    </>
  );
}

async function openInnerDialog(): Promise<HTMLElement> {
  const opener = screen.getByRole("button", { name: "Open inner dialog" });
  opener.focus();
  fireEvent.click(opener);
  await screen.findByRole("dialog", { name: "Inner dialog" });
  expect(screen.getByTestId("opener-spinner")).toBeDefined();
  return opener;
}

describe("an overlay given the control that opened it", () => {
  it.each(["dialog", "sheet"] as const)(
    "returns focus to that control in a trigger-less %s while another element held focus",
    async (kind) => {
      render(<NamedOpenerOverlay kind={kind} />);
      const opener = openNamedOpenerUnfocused();
      await screen.findByRole("dialog");

      await closeAndSettle("Escape");

      expect(document.activeElement).toBe(opener);
    },
  );

  it("follows the fallback chain, not the element that was focused, when that control is removed", async () => {
    render(<NamedOpenerOverlay kind="dialog" />);
    openNamedOpenerUnfocused();
    await screen.findByRole("dialog");
    const tileLayer = screen.getByTestId("pane-tab-layer");

    await closeAfterRemovingOpener();

    expect(document.activeElement).toBe(tileLayer);
  });

  it("returns focus to that control when the close also removes a node from the dialog around it", async () => {
    const onFocusReturnComplete = vi.fn();
    render(
      <NestedOpenerDialog onFocusReturnComplete={onFocusReturnComplete} />,
    );
    const opener = await openInnerDialog();

    await closeAndSettle("Escape");

    expect(screen.queryByTestId("opener-spinner")).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(onFocusReturnComplete).toHaveBeenCalledOnce();
  });

  it("leaves focus on another control of the dialog around it, moved there before the focus step", async () => {
    render(<NestedOpenerDialog onFocusReturnComplete={vi.fn()} />);
    await openInnerDialog();
    const other = screen.getByText("Other control");

    vi.useFakeTimers();
    closeDialog("Escape");
    act(() => other.focus());
    await settleFocusStep();

    expect(document.activeElement).toBe(other);
  });
});

describe("overlay focus return", () => {
  it.each(["Escape", "close button"] as const)(
    "returns focus to the opener when a trigger-less dialog closes by %s",
    async (method) => {
      const onFocusReturnComplete = vi.fn();
      render(
        <ProgrammaticDialog
          onCloseAutoFocus={undefined}
          onFocusReturnComplete={onFocusReturnComplete}
        />,
      );
      const opener = screen.getByRole("textbox", { name: "Page search" });
      opener.focus();
      fireEvent.click(
        screen.getByRole("button", { name: "Open programmatically" }),
      );
      await screen.findByRole("dialog", { name: "Dialog title" });

      await closeAndSettle(method);
      expect(document.activeElement).toBe(opener);
      expect(onFocusReturnComplete).toHaveBeenCalledOnce();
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
    await closeAndSettle("Escape");
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Dialog trigger" }),
    );
  });

  it("honors a caller close-autofocus handler that prevents focus return", async () => {
    const onCloseAutoFocus = vi.fn((event: Event) => event.preventDefault());
    const onFocusReturnComplete = vi.fn();

    render(
      <ProgrammaticDialog
        onCloseAutoFocus={onCloseAutoFocus}
        onFocusReturnComplete={onFocusReturnComplete}
      />,
    );
    const opener = screen.getByRole("textbox", { name: "Page search" });
    opener.focus();
    fireEvent.click(
      screen.getByRole("button", { name: "Open programmatically" }),
    );
    await screen.findByRole("dialog", { name: "Dialog title" });
    await closeAndSettle("Escape");

    expect(onCloseAutoFocus).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(document.body);
    expect(onFocusReturnComplete).toHaveBeenCalledOnce();
  });

  it("forwards focus return completion to a successor overlay", async () => {
    const sourceComplete = vi.fn();
    const successorComplete = vi.fn();
    function ChainedDialogs() {
      const [sourceOpen, setSourceOpen] = useState(false);
      const [successorOpen, setSuccessorOpen] = useState(false);
      return (
        <>
          <input aria-label="Page search" />
          <button type="button" onClick={() => setSourceOpen(true)}>
            Open source dialog
          </button>
          <Dialog open={sourceOpen} onOpenChange={setSourceOpen}>
            <DialogContent onFocusReturnComplete={sourceComplete}>
              <DialogTitle>Source dialog</DialogTitle>
              <button
                type="button"
                onClick={() => {
                  flushSync(() => setSourceOpen(false));
                  flushSync(() => setSuccessorOpen(true));
                }}
              >
                Open successor dialog
              </button>
            </DialogContent>
          </Dialog>
          <Dialog open={successorOpen} onOpenChange={setSuccessorOpen}>
            <DialogContent onFocusReturnComplete={successorComplete}>
              <DialogTitle>Successor dialog</DialogTitle>
            </DialogContent>
          </Dialog>
        </>
      );
    }

    render(<ChainedDialogs />);
    const opener = screen.getByRole("textbox", { name: "Page search" });
    opener.focus();
    fireEvent.click(screen.getByRole("button", { name: "Open source dialog" }));
    const source = await screen.findByRole("dialog", { name: "Source dialog" });
    vi.useFakeTimers();
    fireEvent.click(
      within(source).getByRole("button", { name: "Open successor dialog" }),
    );
    const successor = screen.getByRole("dialog", {
      name: "Successor dialog",
    });
    await settleFocusStep();

    expect(sourceComplete).not.toHaveBeenCalled();
    expect(successor.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(successor, { key: "Escape" });
    await settleFocusStep();

    expect(sourceComplete).toHaveBeenCalledOnce();
    expect(successorComplete).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(opener);
  });

  it("leaves focus to a primary-focus request still waiting to place it", async () => {
    render(
      <TileOpenerDialog
        removeLayerWithOpener={false}
        removePaneWithOpener={false}
        includeActivePaneFallback
      />,
    );
    document.body.focus();
    fireEvent.click(
      screen.getByRole("button", { name: "Open programmatically" }),
    );
    await screen.findByRole("dialog", { name: "Dialog title" });
    // What the dialog's action asked for: a composer that has not mounted yet.
    requestPrimaryFocus({ kind: "composer", surfaceId: "new-channel" });

    await closeAndSettle("Escape");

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
    vi.useFakeTimers();
    fireEvent.click(
      within(palette).getByRole("button", { name: "Report issue" }),
    );
    const report = screen.getByRole("dialog", { name: "Report" });
    await settleFocusStep();
    expect(report.contains(document.activeElement)).toBe(true);

    await closeAndSettle("Escape");
    expect(document.activeElement).toBe(opener);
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
    await closeAndSettle("Escape");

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
    await closeAndSettle("Escape");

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
    await settleFocusStep();
    expect(reopenedDialog.contains(document.activeElement)).toBe(true);

    await closeAndSettle("Escape");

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

    await closeAndSettle("Escape");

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

    await closeAndSettle("Escape");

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

  it("falls back to the focused surface's selected layer when a trigger-less dialog opens on the body", async () => {
    render(
      <TileOpenerDialog
        removeLayerWithOpener={false}
        removePaneWithOpener={false}
        includeActivePaneFallback
      />,
    );
    document.body.focus();
    fireEvent.click(
      screen.getByRole("button", { name: "Open programmatically" }),
    );
    await screen.findByRole("dialog", { name: "Dialog title" });

    await closeAndSettle("Escape");

    expect(document.activeElement).toBe(
      document.querySelector(
        '[data-surface-ref="focused"] [data-testid="pane-tab-layer"][data-selected="true"]',
      ),
    );
  });

  it("keeps focus on the body when only an unfocused surface has an active pane", async () => {
    render(
      <>
        <UnfocusedPaneSurface />
        <ProgrammaticDialog onCloseAutoFocus={undefined} />
      </>,
    );
    document.body.focus();
    fireEvent.click(
      screen.getByRole("button", { name: "Open programmatically" }),
    );
    await screen.findByRole("dialog", { name: "Dialog title" });

    await closeAndSettle("Escape");

    expect(document.activeElement).toBe(document.body);
  });

  it("keeps focus on a hosted guest page when the catcher forwards focus to its sibling webview", async () => {
    render(<HostedGuestDialog />);
    const catcher = screen.getByTestId("hosted-guest-catcher");
    const webview = screen.getByTestId("hosted-guest-webview");
    const tileLayer = screen.getByTestId("pane-tab-layer");
    HTMLElement.prototype.focus.call(catcher);
    expect(document.activeElement).toBe(catcher);

    fireEvent.click(screen.getByRole("button", { name: "Open hosted dialog" }));
    await screen.findByRole("dialog", { name: "Hosted dialog" });

    await closeAndSettle("Escape");

    expect(document.activeElement).toBe(webview);
    expect(document.activeElement).not.toBe(tileLayer);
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
    await closeAndSettle("Escape");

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
    await closeAndSettle("Escape");
    expect(document.activeElement).toBe(opener);
  });

  it("falls back to the focused surface's selected layer when a trigger-less sheet opens on the body", async () => {
    function ProgrammaticSheet() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <ActivePaneSurfaces />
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
    document.body.focus();
    fireEvent.click(screen.getByRole("button", { name: "Open sheet" }));
    await screen.findByRole("dialog", { name: "Sheet title" });

    await closeAndSettle("Escape");

    expect(document.activeElement).toBe(
      document.querySelector(
        '[data-surface-ref="focused"] [data-testid="pane-tab-layer"][data-selected="true"]',
      ),
    );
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
    await closeAndSettle("Escape");
    expect(document.activeElement).toBe(opener);
  });

  it("falls back to the focused surface's selected layer when a trigger-less drawer opens on the body", async () => {
    function ProgrammaticDrawer() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <ActivePaneSurfaces />
          <button type="button" onClick={() => setOpen(true)}>
            Open drawer
          </button>
          <Drawer open={open} onOpenChange={setOpen}>
            <DrawerContent>
              <DrawerTitle>Drawer title</DrawerTitle>
            </DrawerContent>
          </Drawer>
        </>
      );
    }

    render(<ProgrammaticDrawer />);
    document.body.focus();
    fireEvent.click(screen.getByRole("button", { name: "Open drawer" }));
    await screen.findByRole("dialog", { name: "Drawer title" });

    await closeAndSettle("Escape");

    expect(document.activeElement).toBe(
      document.querySelector(
        '[data-surface-ref="focused"] [data-testid="pane-tab-layer"][data-selected="true"]',
      ),
    );
  });
});
