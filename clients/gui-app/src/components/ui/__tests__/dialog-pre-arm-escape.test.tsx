import {
  StrictMode,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import { Tooltip as TooltipPrimitive } from "radix-ui";
import { afterEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { PortalConcealmentProvider } from "@/components/ui/portal-concealment-context";
import { DialogOverlayBoundaryContext } from "@/providers/dialog-overlay-boundary-context";

function isCaptureOption(
  options: boolean | AddEventListenerOptions | EventListenerOptions | undefined,
): boolean {
  if (typeof options === "boolean") return options;
  if (typeof options === "object") {
    return options.capture === true;
  }
  return false;
}

function isKeydownCallWithCapture(
  type: string,
  listener: EventListenerOrEventListenerObject | null,
  options: boolean | AddEventListenerOptions | EventListenerOptions | undefined,
  capture: boolean,
): boolean {
  return (
    type === "keydown" &&
    listener !== null &&
    isCaptureOption(options) === capture
  );
}

interface KeydownListenerTracker {
  readonly captureAddCount: () => number;
  readonly captureActiveCount: () => number;
  readonly bubbleAddCount: () => number;
  readonly bubbleActiveCount: () => number;
  readonly handoffHasContinuousCoverage: (
    baselineCaptureAddCount: number,
  ) => boolean;
}

interface ListenerOp {
  readonly order: number;
  readonly kind: "add" | "remove";
  readonly capture: boolean;
  readonly listener: EventListenerOrEventListenerObject;
}

function collectKeydownOps(
  addSpy: MockInstance<Document["addEventListener"]>,
  removeSpy: MockInstance<Document["removeEventListener"]>,
): ListenerOp[] {
  const ops: ListenerOp[] = [];

  for (let i = 0; i < addSpy.mock.calls.length; i += 1) {
    const [type, listener, options] = addSpy.mock.calls[i];
    if (type === "keydown") {
      ops.push({
        order: addSpy.mock.invocationCallOrder[i],
        kind: "add",
        capture: isCaptureOption(options),
        listener,
      });
    }
  }

  for (let i = 0; i < removeSpy.mock.calls.length; i += 1) {
    const [type, listener, options] = removeSpy.mock.calls[i];
    if (type === "keydown") {
      ops.push({
        order: removeSpy.mock.invocationCallOrder[i],
        kind: "remove",
        capture: isCaptureOption(options),
        listener,
      });
    }
  }

  ops.sort((a, b) => a.order - b.order);
  return ops;
}

function countAddsForCapture(
  addSpy: MockInstance<Document["addEventListener"]>,
  capture: boolean,
): number {
  return addSpy.mock.calls.filter(([type, listener, options]) =>
    isKeydownCallWithCapture(type, listener, options, capture),
  ).length;
}

function countActiveForCapture(
  addSpy: MockInstance<Document["addEventListener"]>,
  removeSpy: MockInstance<Document["removeEventListener"]>,
  capture: boolean,
): number {
  const ops = collectKeydownOps(addSpy, removeSpy);
  const active = new Set<EventListenerOrEventListenerObject>();
  for (const op of ops) {
    if (op.capture !== capture) continue;
    if (op.kind === "add") {
      active.add(op.listener);
    } else {
      active.delete(op.listener);
    }
  }
  return active.size;
}

function collectDialogHandoffOps(
  allOps: readonly ListenerOp[],
  baselineCaptureAddCount: number,
): ListenerOp[] {
  const dialogCaptureListeners = new Set<EventListenerOrEventListenerObject>();
  const dialogOps: ListenerOp[] = [];
  let seenCaptureAdds = 0;

  for (const op of allOps) {
    if (!op.capture) {
      dialogOps.push(op);
      continue;
    }
    if (op.kind === "add") {
      seenCaptureAdds += 1;
      if (seenCaptureAdds > baselineCaptureAddCount) {
        dialogCaptureListeners.add(op.listener);
        dialogOps.push(op);
      }
    } else if (dialogCaptureListeners.has(op.listener)) {
      dialogOps.push(op);
    }
  }

  return dialogOps;
}

function hasCaptureBeforeBubbleDetach(
  dialogOps: readonly ListenerOp[],
): boolean {
  const firstCaptureAdd = dialogOps.find(
    (op) => op.capture && op.kind === "add",
  );
  const lastBubbleRemove = [...dialogOps]
    .reverse()
    .find((op) => !op.capture && op.kind === "remove");

  return (
    firstCaptureAdd !== undefined &&
    lastBubbleRemove !== undefined &&
    firstCaptureAdd.order < lastBubbleRemove.order
  );
}

function checkHandoffContinuousCoverage(
  addSpy: MockInstance<Document["addEventListener"]>,
  removeSpy: MockInstance<Document["removeEventListener"]>,
  baselineCaptureAddCount: number,
): boolean {
  const dialogOps = collectDialogHandoffOps(
    collectKeydownOps(addSpy, removeSpy),
    baselineCaptureAddCount,
  );
  const firstBubbleAddIndex = dialogOps.findIndex(
    (op) => !op.capture && op.kind === "add",
  );
  if (firstBubbleAddIndex === -1 || !hasCaptureBeforeBubbleDetach(dialogOps)) {
    return false;
  }

  const activeBubble = new Set<EventListenerOrEventListenerObject>();
  const activeCapture = new Set<EventListenerOrEventListenerObject>();
  for (let i = 0; i < dialogOps.length; i += 1) {
    const op = dialogOps[i];
    const targetSet = op.capture ? activeCapture : activeBubble;
    if (op.kind === "add") {
      targetSet.add(op.listener);
    } else {
      targetSet.delete(op.listener);
    }
    if (
      i >= firstBubbleAddIndex &&
      activeBubble.size + activeCapture.size < 1
    ) {
      return false;
    }
  }

  return activeBubble.size === 0 && activeCapture.size >= 1;
}

function trackDocumentKeydownListeners(): KeydownListenerTracker {
  const addSpy = vi.spyOn(document, "addEventListener");
  const removeSpy = vi.spyOn(document, "removeEventListener");

  return {
    captureAddCount: () => countAddsForCapture(addSpy, true),
    captureActiveCount: () => countActiveForCapture(addSpy, removeSpy, true),
    bubbleAddCount: () => countAddsForCapture(addSpy, false),
    bubbleActiveCount: () => countActiveForCapture(addSpy, removeSpy, false),
    handoffHasContinuousCoverage: (baselineCaptureAddCount: number) =>
      checkHandoffContinuousCoverage(
        addSpy,
        removeSpy,
        baselineCaptureAddCount,
      ),
  };
}

interface PreArmEscapeDispatchResult {
  readonly sawFocusIn: boolean;
  readonly radixCaptureArmedAtDispatch: boolean;
  readonly dispatchedEvent: KeyboardEvent | null;
}

function dispatchEscapeOnPreArmFocusIn(options: {
  readonly keydownTracker: KeydownListenerTracker;
  readonly matchDialog: (dialog: HTMLElement) => boolean;
  readonly resolveDispatchTarget: (
    focusTarget: Element,
    dialog: HTMLElement,
  ) => Element;
  readonly isComposing: boolean;
  readonly keyCode?: number;
  readonly openDialog: () => void;
}): PreArmEscapeDispatchResult {
  const baselineAddCount = options.keydownTracker.captureAddCount();
  let sawFocusIn = false;
  let radixCaptureArmedAtDispatch = false;
  let dispatchedEvent: KeyboardEvent | null = null;

  const handleFocusIn = (event: FocusEvent): void => {
    if (!(event.target instanceof Element)) return;
    const dialog = event.target.closest('[data-slot="dialog-content"]');
    if (!(dialog instanceof HTMLElement)) return;
    if (!options.matchDialog(dialog)) return;

    document.removeEventListener("focusin", handleFocusIn, { capture: true });
    sawFocusIn = true;
    radixCaptureArmedAtDispatch =
      options.keydownTracker.captureAddCount() > baselineAddCount;

    const dispatchTarget = options.resolveDispatchTarget(event.target, dialog);
    const escapeEvent = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
      isComposing: options.isComposing,
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- Safari reports post-compositionend IME Escape via keyCode 229; KeyboardEventInit has no non-deprecated equivalent
      ...(options.keyCode !== undefined ? { keyCode: options.keyCode } : {}),
    });
    dispatchTarget.dispatchEvent(escapeEvent);
    dispatchedEvent = escapeEvent;
  };

  document.addEventListener("focusin", handleFocusIn, { capture: true });
  try {
    options.openDialog();
  } finally {
    document.removeEventListener("focusin", handleFocusIn, { capture: true });
  }

  return {
    sawFocusIn,
    radixCaptureArmedAtDispatch,
    dispatchedEvent,
  };
}

function BackgroundClosedTooltip(): ReactNode {
  return (
    <TooltipPrimitive.Provider>
      <TooltipPrimitive.Root open={false}>
        <TooltipPrimitive.Trigger asChild>
          <button type="button">Trigger</button>
        </TooltipPrimitive.Trigger>
        <TooltipPrimitive.Portal forceMount>
          <TooltipPrimitive.Content forceMount>Tip</TooltipPrimitive.Content>
        </TooltipPrimitive.Portal>
      </TooltipPrimitive.Root>
    </TooltipPrimitive.Provider>
  );
}

// Radix listens for Escape before its own autofocus.
// Move real focus in layout, after refs attach and before passive effects.
function useEarlyDialogFocus(enabled: boolean): void {
  useLayoutEffect(() => {
    if (!enabled) return;
    const dialogs = document.querySelectorAll<HTMLElement>(
      '[data-slot="dialog-content"]',
    );
    if (dialogs.length > 0) dialogs.item(dialogs.length - 1).focus();
  });
}

function WithBackgroundTooltip(props: {
  readonly deferFocus?: boolean;
  readonly children: ReactNode;
}): ReactNode {
  useEarlyDialogFocus(!props.deferFocus);
  return (
    <>
      <BackgroundClosedTooltip />
      {props.children}
    </>
  );
}

async function renderSettledBackgroundTooltip(
  keydownTracker: KeydownListenerTracker,
): Promise<RenderResult> {
  const view = render(<WithBackgroundTooltip>{null}</WithBackgroundTooltip>);
  await act(async () => {});
  // Tooltip input modality tracking and its mounted dismissable layer.
  expect(keydownTracker.captureActiveCount()).toBe(2);
  return view;
}

function BoundaryPopoverContent(props: {
  readonly boundary: HTMLDivElement | null;
  readonly onPopoverOpenChange: (open: boolean) => void;
}): ReactNode {
  if (props.boundary === null) return null;
  return (
    <DialogOverlayBoundaryContext.Provider value={props.boundary}>
      <Popover defaultOpen onOpenChange={props.onPopoverOpenChange}>
        <PopoverTrigger>Open popover</PopoverTrigger>
        <PopoverContent data-testid="nested-popover">
          <button type="button">Popover action</button>
        </PopoverContent>
      </Popover>
    </DialogOverlayBoundaryContext.Provider>
  );
}

function DialogWithBoundaryPopover(props: {
  readonly onDialogOpenChange: (open: boolean) => void;
  readonly onDialogEscapeKeyDown: (event: KeyboardEvent) => void;
  readonly onPopoverOpenChange: (open: boolean) => void;
}): ReactNode {
  const [boundary, setBoundary] = useState<HTMLDivElement | null>(null);
  useEarlyDialogFocus(boundary !== null);
  return (
    <Dialog open onOpenChange={props.onDialogOpenChange}>
      <DialogContent
        ref={setBoundary}
        data-testid="outer-dialog"
        onEscapeKeyDown={props.onDialogEscapeKeyDown}
      >
        <DialogTitle>Outer dialog</DialogTitle>
        <BoundaryPopoverContent
          boundary={boundary}
          onPopoverOpenChange={props.onPopoverOpenChange}
        />
      </DialogContent>
    </Dialog>
  );
}

function NestedDialogs(props: {
  readonly showInner: boolean;
  readonly onOuterOpenChange: (open: boolean) => void;
  readonly onOuterEscapeKeyDown: (event: KeyboardEvent) => void;
  readonly onInnerOpenChange: (open: boolean) => void;
  readonly onInnerEscapeKeyDown: (event: KeyboardEvent) => void;
  readonly innerHasBoundaryPopover: boolean;
  readonly onPopoverOpenChange: ((open: boolean) => void) | undefined;
}): ReactNode {
  const [innerBoundary, setInnerBoundary] = useState<HTMLDivElement | null>(
    null,
  );
  useEarlyDialogFocus(
    !props.showInner ||
      !props.innerHasBoundaryPopover ||
      innerBoundary !== null,
  );

  return (
    <Dialog open onOpenChange={props.onOuterOpenChange}>
      <DialogContent
        data-testid="outer-dialog"
        onEscapeKeyDown={props.onOuterEscapeKeyDown}
      >
        <DialogTitle>Outer dialog</DialogTitle>
        {props.showInner ? (
          <Dialog defaultOpen onOpenChange={props.onInnerOpenChange}>
            <DialogContent
              ref={props.innerHasBoundaryPopover ? setInnerBoundary : undefined}
              data-testid="inner-dialog"
              onEscapeKeyDown={props.onInnerEscapeKeyDown}
            >
              <DialogTitle>Inner dialog</DialogTitle>
              {props.innerHasBoundaryPopover ? (
                <BoundaryPopoverContent
                  boundary={innerBoundary}
                  onPopoverOpenChange={props.onPopoverOpenChange ?? (() => {})}
                />
              ) : null}
            </DialogContent>
          </Dialog>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function PreventedAutoFocusNestedDialogs(props: {
  readonly showInner: boolean;
  readonly onOuterOpenChange: (open: boolean) => void;
  readonly onOuterEscapeKeyDown: (event: KeyboardEvent) => void;
  readonly onInnerOpenChange: (open: boolean) => void;
  readonly onInnerEscapeKeyDown: (event: KeyboardEvent) => void;
  readonly onInnerPreArmLayout: (() => void) | undefined;
}): ReactNode {
  const [innerNode, setInnerNode] = useState<HTMLDivElement | null>(null);
  const firedRef = useRef(false);
  const { onInnerPreArmLayout } = props;

  // Ref attachment runs in Commit 2 right before registerPreArmNode attaches the bubble listener;
  // reacting to that state in useLayoutEffect runs in Commit 3 before passive effects arm Radix.
  useLayoutEffect(() => {
    if (
      innerNode === null ||
      firedRef.current ||
      onInnerPreArmLayout === undefined
    ) {
      return;
    }
    firedRef.current = true;
    onInnerPreArmLayout();
  }, [innerNode, onInnerPreArmLayout]);

  return (
    <Dialog open onOpenChange={props.onOuterOpenChange}>
      <DialogContent
        data-testid="outer-dialog"
        onEscapeKeyDown={props.onOuterEscapeKeyDown}
      >
        <DialogTitle>Outer dialog</DialogTitle>
        <button type="button">Outer action</button>
        {props.showInner ? (
          <Dialog defaultOpen onOpenChange={props.onInnerOpenChange}>
            <DialogContent
              ref={onInnerPreArmLayout !== undefined ? setInnerNode : undefined}
              data-testid="inner-dialog"
              onEscapeKeyDown={props.onInnerEscapeKeyDown}
              onOpenAutoFocus={(event) => event.preventDefault()}
            >
              <DialogTitle>Inner dialog</DialogTitle>
              <button type="button">Inner action</button>
            </DialogContent>
          </Dialog>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function ConcealableControlledDialog(props: {
  readonly concealed: boolean;
  readonly onOpenChangeSpy: (open: boolean) => void;
  readonly onEscapeKeyDown: (event: KeyboardEvent) => void;
}): ReactNode {
  const [open, setOpen] = useState(true);
  return (
    <PortalConcealmentProvider value={props.concealed}>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          props.onOpenChangeSpy(next);
        }}
      >
        <DialogContent onEscapeKeyDown={props.onEscapeKeyDown}>
          <DialogTitle>Concealable dialog</DialogTitle>
        </DialogContent>
      </Dialog>
    </PortalConcealmentProvider>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Dialog pre-arm Escape dismissal", () => {
  it("dismisses a controlled Dialog when Escape fires during pre-arm focusin", async () => {
    const keydownTracker = trackDocumentKeydownListeners();
    const onEscapeKeyDown = vi.fn();
    const onOpenChange = vi.fn();
    const view = await renderSettledBackgroundTooltip(keydownTracker);

    const result = dispatchEscapeOnPreArmFocusIn({
      keydownTracker,
      matchDialog: () => true,
      resolveDispatchTarget: (focusTarget) => focusTarget,
      isComposing: false,
      openDialog: () => {
        view.rerender(
          <WithBackgroundTooltip>
            <Dialog open onOpenChange={onOpenChange}>
              <DialogContent onEscapeKeyDown={onEscapeKeyDown}>
                <DialogTitle>Controlled dialog</DialogTitle>
              </DialogContent>
            </Dialog>
          </WithBackgroundTooltip>,
        );
      },
    });

    expect(result.sawFocusIn).toBe(true);
    expect(result.radixCaptureArmedAtDispatch).toBe(false);
    expect(result.dispatchedEvent?.defaultPrevented).toBe(true);
    expect(onEscapeKeyDown).toHaveBeenCalledOnce();
    expect(onEscapeKeyDown).toHaveBeenCalledWith(result.dispatchedEvent);
    expect(onOpenChange).toHaveBeenCalledOnce();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("unmounts an uncontrolled Dialog and calls onOpenChange(false) once on pre-arm Escape", async () => {
    const keydownTracker = trackDocumentKeydownListeners();
    const onOpenChange = vi.fn();
    const onFocusReturnComplete = vi.fn();
    const view = await renderSettledBackgroundTooltip(keydownTracker);

    const result = dispatchEscapeOnPreArmFocusIn({
      keydownTracker,
      matchDialog: () => true,
      resolveDispatchTarget: (focusTarget) => focusTarget,
      isComposing: false,
      openDialog: () => {
        view.rerender(
          <WithBackgroundTooltip>
            <Dialog defaultOpen onOpenChange={onOpenChange}>
              <DialogContent onFocusReturnComplete={onFocusReturnComplete}>
                <DialogTitle>Uncontrolled dialog</DialogTitle>
              </DialogContent>
            </Dialog>
          </WithBackgroundTooltip>,
        );
      },
    });

    expect(result.sawFocusIn).toBe(true);
    expect(result.radixCaptureArmedAtDispatch).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onOpenChange).toHaveBeenCalledOnce();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    await waitFor(() => expect(onFocusReturnComplete).toHaveBeenCalledOnce());
  });

  it("honors caller preventDefault during the pre-arm window", async () => {
    const keydownTracker = trackDocumentKeydownListeners();
    const onOpenChange = vi.fn();
    const onEscapeKeyDown = vi.fn((event: KeyboardEvent) => {
      event.preventDefault();
    });
    const view = await renderSettledBackgroundTooltip(keydownTracker);

    const result = dispatchEscapeOnPreArmFocusIn({
      keydownTracker,
      matchDialog: () => true,
      resolveDispatchTarget: (focusTarget) => focusTarget,
      isComposing: false,
      openDialog: () => {
        view.rerender(
          <WithBackgroundTooltip>
            <Dialog defaultOpen onOpenChange={onOpenChange}>
              <DialogContent onEscapeKeyDown={onEscapeKeyDown}>
                <DialogTitle>Prevented pre-arm</DialogTitle>
              </DialogContent>
            </Dialog>
          </WithBackgroundTooltip>,
        );
      },
    });

    expect(result.sawFocusIn).toBe(true);
    expect(result.radixCaptureArmedAtDispatch).toBe(false);
    expect(result.dispatchedEvent?.defaultPrevented).toBe(true);
    expect(onEscapeKeyDown).toHaveBeenCalledOnce();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("dialog", { name: "Prevented pre-arm" }),
    ).not.toBeNull();
  });

  it("invokes onEscapeKeyDown once per Escape after Radix arms over a background tooltip and detaches pre-arm", async () => {
    const keydownTracker = trackDocumentKeydownListeners();
    const onOpenChange = vi.fn();
    let shouldPrevent = true;
    const onEscapeKeyDown = vi.fn((event: KeyboardEvent) => {
      if (shouldPrevent) {
        event.preventDefault();
      }
    });
    const view = await renderSettledBackgroundTooltip(keydownTracker);
    const baselineAddCount = keydownTracker.captureAddCount();

    view.rerender(
      <WithBackgroundTooltip>
        <Dialog defaultOpen onOpenChange={onOpenChange}>
          <DialogContent onEscapeKeyDown={onEscapeKeyDown}>
            <DialogTitle>Settled escape</DialogTitle>
          </DialogContent>
        </Dialog>
      </WithBackgroundTooltip>,
    );

    await act(async () => {});
    expect(keydownTracker.captureAddCount()).toBeGreaterThan(baselineAddCount);
    expect(keydownTracker.captureActiveCount()).toBe(3);
    expect(keydownTracker.bubbleAddCount()).toBeGreaterThan(0);
    expect(keydownTracker.bubbleActiveCount()).toBe(0);
    expect(keydownTracker.handoffHasContinuousCoverage(baselineAddCount)).toBe(
      true,
    );

    const dialog = screen.getByRole("dialog", { name: "Settled escape" });
    const preventedEscape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      dialog.dispatchEvent(preventedEscape);
    });

    expect(preventedEscape.defaultPrevented).toBe(true);
    expect(onEscapeKeyDown).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("dialog", { name: "Settled escape" }),
    ).not.toBeNull();

    shouldPrevent = false;
    const dismissEscape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      dialog.dispatchEvent(dismissEscape);
    });

    expect(dismissEscape.defaultPrevented).toBe(true);
    expect(onEscapeKeyDown).toHaveBeenCalledTimes(2);
    expect(onOpenChange).toHaveBeenCalledOnce();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByRole("dialog", { name: "Settled escape" })).toBeNull();
    expect(keydownTracker.bubbleActiveCount()).toBe(0);
  });

  it("detaches bubble-phase pre-arm listeners cleanly under React.StrictMode on settle and unmount", async () => {
    const keydownTracker = trackDocumentKeydownListeners();
    const onOpenChange = vi.fn();

    const settledView = render(
      <StrictMode>
        <Dialog open onOpenChange={onOpenChange}>
          <DialogContent>
            <DialogTitle>StrictMode settled</DialogTitle>
          </DialogContent>
        </Dialog>
      </StrictMode>,
    );

    await act(async () => {});
    expect(keydownTracker.bubbleAddCount()).toBeGreaterThan(0);
    expect(keydownTracker.bubbleActiveCount()).toBe(0);

    settledView.unmount();
    expect(keydownTracker.bubbleActiveCount()).toBe(0);
    expect(keydownTracker.captureActiveCount()).toBe(0);

    const preArmView = render(
      <StrictMode>
        <WithBackgroundTooltip>{null}</WithBackgroundTooltip>
      </StrictMode>,
    );
    await act(async () => {});
    const bubbleAddsBeforeOpen = keydownTracker.bubbleAddCount();

    const result = dispatchEscapeOnPreArmFocusIn({
      keydownTracker,
      matchDialog: () => true,
      resolveDispatchTarget: (focusTarget) => focusTarget,
      isComposing: false,
      openDialog: () => {
        preArmView.rerender(
          <StrictMode>
            <WithBackgroundTooltip>
              <Dialog defaultOpen onOpenChange={onOpenChange}>
                <DialogContent>
                  <DialogTitle>StrictMode pre-arm</DialogTitle>
                </DialogContent>
              </Dialog>
            </WithBackgroundTooltip>
          </StrictMode>,
        );
      },
    });

    expect(result.sawFocusIn).toBe(true);
    expect(result.radixCaptureArmedAtDispatch).toBe(false);
    expect(onOpenChange).toHaveBeenCalledOnce();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(keydownTracker.bubbleAddCount()).toBeGreaterThan(
      bubbleAddsBeforeOpen,
    );
    expect(keydownTracker.bubbleActiveCount()).toBe(0);

    preArmView.unmount();
    expect(keydownTracker.bubbleActiveCount()).toBe(0);
    expect(keydownTracker.captureActiveCount()).toBe(0);
  });

  it("ignores pre-arm Escape events while IME composition is active", async () => {
    const keydownTracker = trackDocumentKeydownListeners();
    const onEscapeKeyDown = vi.fn();
    const onOpenChange = vi.fn();
    const view = await renderSettledBackgroundTooltip(keydownTracker);

    const result = dispatchEscapeOnPreArmFocusIn({
      keydownTracker,
      matchDialog: () => true,
      resolveDispatchTarget: (focusTarget) => focusTarget,
      isComposing: true,
      openDialog: () => {
        view.rerender(
          <WithBackgroundTooltip>
            <Dialog defaultOpen onOpenChange={onOpenChange}>
              <DialogContent onEscapeKeyDown={onEscapeKeyDown}>
                <DialogTitle>Composing dialog</DialogTitle>
              </DialogContent>
            </Dialog>
          </WithBackgroundTooltip>,
        );
      },
    });

    expect(result.sawFocusIn).toBe(true);
    expect(result.radixCaptureArmedAtDispatch).toBe(false);
    expect(result.dispatchedEvent?.defaultPrevented).toBe(false);
    expect(onEscapeKeyDown).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("dialog", { name: "Composing dialog" }),
    ).not.toBeNull();
  });

  it("ignores Safari post-compositionend IME Escape (isComposing=false, keyCode=229) during pre-arm", async () => {
    const keydownTracker = trackDocumentKeydownListeners();
    const onEscapeKeyDown = vi.fn();
    const onOpenChange = vi.fn();
    const view = await renderSettledBackgroundTooltip(keydownTracker);

    const result = dispatchEscapeOnPreArmFocusIn({
      keydownTracker,
      matchDialog: () => true,
      resolveDispatchTarget: (focusTarget) => focusTarget,
      isComposing: false,
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- Safari reports post-compositionend IME Escape via keyCode 229; KeyboardEventInit has no non-deprecated equivalent
      keyCode: 229,
      openDialog: () => {
        view.rerender(
          <WithBackgroundTooltip>
            <Dialog defaultOpen onOpenChange={onOpenChange}>
              <DialogContent onEscapeKeyDown={onEscapeKeyDown}>
                <DialogTitle>Safari IME dialog</DialogTitle>
              </DialogContent>
            </Dialog>
          </WithBackgroundTooltip>,
        );
      },
    });

    expect(result.sawFocusIn).toBe(true);
    expect(result.radixCaptureArmedAtDispatch).toBe(false);
    expect(result.dispatchedEvent?.isComposing).toBe(false);
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- Safari reports post-compositionend IME Escape via keyCode 229
    expect(result.dispatchedEvent?.keyCode).toBe(229);
    expect(result.dispatchedEvent?.defaultPrevented).toBe(false);
    expect(onEscapeKeyDown).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("dialog", { name: "Safari IME dialog" }),
    ).not.toBeNull();
  });

  it("does not dismiss outer Dialog when a nested Popover is open via DialogOverlayBoundaryContext", async () => {
    const keydownTracker = trackDocumentKeydownListeners();
    const onDialogOpenChange = vi.fn();
    const onDialogEscapeKeyDown = vi.fn();
    const onPopoverOpenChange = vi.fn();
    const view = await renderSettledBackgroundTooltip(keydownTracker);

    const result = dispatchEscapeOnPreArmFocusIn({
      keydownTracker,
      matchDialog: (dialog) =>
        dialog.getAttribute("data-testid") === "outer-dialog",
      resolveDispatchTarget: (_focusTarget, dialog) => {
        const popoverButton = dialog.querySelector(
          '[data-testid="nested-popover"] button',
        );
        if (popoverButton === null) {
          throw new Error(
            "Expected nested popover button inside outer DialogContent boundary",
          );
        }
        return popoverButton;
      },
      isComposing: false,
      openDialog: () => {
        view.rerender(
          <WithBackgroundTooltip deferFocus>
            <DialogWithBoundaryPopover
              onDialogOpenChange={onDialogOpenChange}
              onDialogEscapeKeyDown={onDialogEscapeKeyDown}
              onPopoverOpenChange={onPopoverOpenChange}
            />
          </WithBackgroundTooltip>,
        );
      },
    });

    expect(result.sawFocusIn).toBe(true);
    expect(result.radixCaptureArmedAtDispatch).toBe(false);
    expect(result.dispatchedEvent?.defaultPrevented).toBe(false);
    expect(onDialogEscapeKeyDown).not.toHaveBeenCalled();
    expect(onDialogOpenChange).not.toHaveBeenCalled();
    expect(onPopoverOpenChange).not.toHaveBeenCalled();

    await act(async () => {});
    expect(keydownTracker.captureActiveCount()).toBe(4);

    const popoverButton = screen.getByRole("button", {
      name: "Popover action",
    });
    expect(screen.getByTestId("outer-dialog").contains(popoverButton)).toBe(
      true,
    );

    act(() => {
      popoverButton.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
    });

    expect(onPopoverOpenChange).toHaveBeenCalledOnce();
    expect(onPopoverOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByTestId("nested-popover")).toBeNull();
    expect(screen.queryByTestId("outer-dialog")).not.toBeNull();
    expect(onDialogEscapeKeyDown).not.toHaveBeenCalled();
    expect(onDialogOpenChange).not.toHaveBeenCalled();
  });

  it("does not dismiss Dialog during pre-arm when a nested Popover portals into document.body", async () => {
    const keydownTracker = trackDocumentKeydownListeners();
    const onDialogOpenChange = vi.fn();
    const onDialogEscapeKeyDown = vi.fn();
    const onPopoverOpenChange = vi.fn();
    const view = await renderSettledBackgroundTooltip(keydownTracker);

    const result = dispatchEscapeOnPreArmFocusIn({
      keydownTracker,
      matchDialog: (dialog) =>
        dialog.getAttribute("data-testid") === "body-portal-dialog",
      resolveDispatchTarget: (focusTarget) => focusTarget,
      isComposing: false,
      openDialog: () => {
        view.rerender(
          <WithBackgroundTooltip>
            <Dialog defaultOpen onOpenChange={onDialogOpenChange}>
              <DialogContent
                data-testid="body-portal-dialog"
                onEscapeKeyDown={onDialogEscapeKeyDown}
              >
                <DialogTitle>Body portal dialog</DialogTitle>
                <Popover defaultOpen onOpenChange={onPopoverOpenChange}>
                  <PopoverTrigger>Open body popover</PopoverTrigger>
                  <PopoverContent data-testid="body-portaled-popover">
                    <button type="button">Body popover action</button>
                  </PopoverContent>
                </Popover>
              </DialogContent>
            </Dialog>
          </WithBackgroundTooltip>,
        );
      },
    });

    const dialog = screen.getByTestId("body-portal-dialog");
    const popover = screen.getByTestId("body-portaled-popover");
    expect(dialog.contains(popover)).toBe(false);
    expect(
      dialog
        .querySelector('[data-slot="popover-trigger"]')
        ?.getAttribute("aria-controls"),
    ).toBe(popover.id);
    expect(result.sawFocusIn).toBe(true);
    expect(result.radixCaptureArmedAtDispatch).toBe(false);
    expect(result.dispatchedEvent?.defaultPrevented).toBe(false);
    expect(onDialogEscapeKeyDown).not.toHaveBeenCalled();
    expect(onDialogOpenChange).not.toHaveBeenCalled();
    expect(onPopoverOpenChange).not.toHaveBeenCalled();
  });

  it("closes only the inner Dialog on pre-arm Escape when nested inside an armed outer Dialog", async () => {
    const keydownTracker = trackDocumentKeydownListeners();
    const onOuterOpenChange = vi.fn();
    const onOuterEscapeKeyDown = vi.fn();
    const onInnerOpenChange = vi.fn();
    const onInnerEscapeKeyDown = vi.fn();

    const view = render(
      <NestedDialogs
        showInner={false}
        onOuterOpenChange={onOuterOpenChange}
        onOuterEscapeKeyDown={onOuterEscapeKeyDown}
        onInnerOpenChange={onInnerOpenChange}
        onInnerEscapeKeyDown={onInnerEscapeKeyDown}
        innerHasBoundaryPopover={false}
        onPopoverOpenChange={undefined}
      />,
    );
    await act(async () => {});
    expect(keydownTracker.captureActiveCount()).toBe(1);

    const result = dispatchEscapeOnPreArmFocusIn({
      keydownTracker,
      matchDialog: (dialog) =>
        dialog.getAttribute("data-testid") === "inner-dialog",
      resolveDispatchTarget: (focusTarget) => focusTarget,
      isComposing: false,
      openDialog: () => {
        view.rerender(
          <NestedDialogs
            showInner
            onOuterOpenChange={onOuterOpenChange}
            onOuterEscapeKeyDown={onOuterEscapeKeyDown}
            onInnerOpenChange={onInnerOpenChange}
            onInnerEscapeKeyDown={onInnerEscapeKeyDown}
            innerHasBoundaryPopover={false}
            onPopoverOpenChange={undefined}
          />,
        );
      },
    });

    expect(result.sawFocusIn).toBe(true);
    expect(result.radixCaptureArmedAtDispatch).toBe(false);
    expect(result.dispatchedEvent?.defaultPrevented).toBe(true);
    expect(onInnerEscapeKeyDown).toHaveBeenCalledOnce();
    expect(onInnerOpenChange).toHaveBeenCalledOnce();
    expect(onInnerOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByTestId("inner-dialog")).toBeNull();
    expect(screen.queryByTestId("outer-dialog")).not.toBeNull();
    expect(onOuterEscapeKeyDown).not.toHaveBeenCalled();
    expect(onOuterOpenChange).not.toHaveBeenCalled();
  });

  it("honors inner onEscapeKeyDown preventDefault during pre-arm without dismissing inner or outer Dialog", async () => {
    const keydownTracker = trackDocumentKeydownListeners();
    const onOuterOpenChange = vi.fn();
    const onOuterEscapeKeyDown = vi.fn();
    const onInnerOpenChange = vi.fn();
    const onInnerEscapeKeyDown = vi.fn((event: KeyboardEvent) => {
      event.preventDefault();
    });

    const view = render(
      <NestedDialogs
        showInner={false}
        onOuterOpenChange={onOuterOpenChange}
        onOuterEscapeKeyDown={onOuterEscapeKeyDown}
        onInnerOpenChange={onInnerOpenChange}
        onInnerEscapeKeyDown={onInnerEscapeKeyDown}
        innerHasBoundaryPopover={false}
        onPopoverOpenChange={undefined}
      />,
    );
    await act(async () => {});
    expect(keydownTracker.captureActiveCount()).toBe(1);

    const result = dispatchEscapeOnPreArmFocusIn({
      keydownTracker,
      matchDialog: (dialog) =>
        dialog.getAttribute("data-testid") === "inner-dialog",
      resolveDispatchTarget: (focusTarget) => focusTarget,
      isComposing: false,
      openDialog: () => {
        view.rerender(
          <NestedDialogs
            showInner
            onOuterOpenChange={onOuterOpenChange}
            onOuterEscapeKeyDown={onOuterEscapeKeyDown}
            onInnerOpenChange={onInnerOpenChange}
            onInnerEscapeKeyDown={onInnerEscapeKeyDown}
            innerHasBoundaryPopover={false}
            onPopoverOpenChange={undefined}
          />,
        );
      },
    });

    expect(result.sawFocusIn).toBe(true);
    expect(result.radixCaptureArmedAtDispatch).toBe(false);
    expect(result.dispatchedEvent?.defaultPrevented).toBe(true);
    expect(onInnerEscapeKeyDown).toHaveBeenCalledOnce();
    expect(onInnerOpenChange).not.toHaveBeenCalled();
    expect(onOuterEscapeKeyDown).not.toHaveBeenCalled();
    expect(onOuterOpenChange).not.toHaveBeenCalled();
    expect(screen.queryByTestId("inner-dialog")).not.toBeNull();
    expect(screen.queryByTestId("outer-dialog")).not.toBeNull();
  });

  it("does not dismiss outer or inner Dialog when inner opens a nested Popover during pre-arm", async () => {
    const keydownTracker = trackDocumentKeydownListeners();
    const onOuterOpenChange = vi.fn();
    const onOuterEscapeKeyDown = vi.fn();
    const onInnerOpenChange = vi.fn();
    const onInnerEscapeKeyDown = vi.fn();
    const onPopoverOpenChange = vi.fn();

    const view = render(
      <NestedDialogs
        showInner={false}
        onOuterOpenChange={onOuterOpenChange}
        onOuterEscapeKeyDown={onOuterEscapeKeyDown}
        onInnerOpenChange={onInnerOpenChange}
        onInnerEscapeKeyDown={onInnerEscapeKeyDown}
        innerHasBoundaryPopover
        onPopoverOpenChange={onPopoverOpenChange}
      />,
    );
    await act(async () => {});
    expect(keydownTracker.captureActiveCount()).toBe(1);

    const result = dispatchEscapeOnPreArmFocusIn({
      keydownTracker,
      matchDialog: (dialog) =>
        dialog.getAttribute("data-testid") === "inner-dialog",
      resolveDispatchTarget: (_focusTarget, dialog) => {
        const popoverButton = dialog.querySelector(
          '[data-testid="nested-popover"] button',
        );
        if (popoverButton === null) {
          throw new Error(
            "Expected nested popover button inside inner DialogContent boundary",
          );
        }
        return popoverButton;
      },
      isComposing: false,
      openDialog: () => {
        view.rerender(
          <NestedDialogs
            showInner
            onOuterOpenChange={onOuterOpenChange}
            onOuterEscapeKeyDown={onOuterEscapeKeyDown}
            onInnerOpenChange={onInnerOpenChange}
            onInnerEscapeKeyDown={onInnerEscapeKeyDown}
            innerHasBoundaryPopover
            onPopoverOpenChange={onPopoverOpenChange}
          />,
        );
      },
    });

    expect(result.sawFocusIn).toBe(true);
    expect(result.radixCaptureArmedAtDispatch).toBe(false);
    expect(result.dispatchedEvent?.defaultPrevented).toBe(true);
    expect(onOuterEscapeKeyDown).not.toHaveBeenCalled();
    expect(onOuterOpenChange).not.toHaveBeenCalled();
    expect(onInnerEscapeKeyDown).not.toHaveBeenCalled();
    expect(onInnerOpenChange).not.toHaveBeenCalled();
    expect(screen.queryByTestId("outer-dialog")).not.toBeNull();
    expect(screen.queryByTestId("inner-dialog")).not.toBeNull();
  });

  it("closes only inner Dialog during pre-arm when onOpenAutoFocus keeps focus on an outer Dialog button", async () => {
    const keydownTracker = trackDocumentKeydownListeners();
    const onOuterOpenChange = vi.fn();
    const onOuterEscapeKeyDown = vi.fn();
    const onInnerOpenChange = vi.fn();
    const onInnerEscapeKeyDown = vi.fn();

    const view = render(
      <PreventedAutoFocusNestedDialogs
        showInner={false}
        onOuterOpenChange={onOuterOpenChange}
        onOuterEscapeKeyDown={onOuterEscapeKeyDown}
        onInnerOpenChange={onInnerOpenChange}
        onInnerEscapeKeyDown={onInnerEscapeKeyDown}
        onInnerPreArmLayout={undefined}
      />,
    );
    await act(async () => {});
    expect(keydownTracker.captureActiveCount()).toBe(1);

    const outerButton = screen.getByRole("button", { name: "Outer action" });
    outerButton.focus();
    expect(document.activeElement).toBe(outerButton);

    const baselineCaptureAddCount = keydownTracker.captureAddCount();
    let sawPreArmLayout = false;
    let radixCaptureArmedAtDispatch = false;
    let activeElementAtDispatch: Element | null = null;
    let dispatchedEventDefaultPrevented = false;

    view.rerender(
      <PreventedAutoFocusNestedDialogs
        showInner
        onOuterOpenChange={onOuterOpenChange}
        onOuterEscapeKeyDown={onOuterEscapeKeyDown}
        onInnerOpenChange={onInnerOpenChange}
        onInnerEscapeKeyDown={onInnerEscapeKeyDown}
        onInnerPreArmLayout={() => {
          sawPreArmLayout = true;
          radixCaptureArmedAtDispatch =
            keydownTracker.captureAddCount() > baselineCaptureAddCount;
          activeElementAtDispatch = document.activeElement;
          const escapeEvent = new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          });
          outerButton.dispatchEvent(escapeEvent);
          dispatchedEventDefaultPrevented = escapeEvent.defaultPrevented;
        }}
      />,
    );

    expect(sawPreArmLayout).toBe(true);
    expect(radixCaptureArmedAtDispatch).toBe(false);
    expect(activeElementAtDispatch).toBe(outerButton);
    expect(dispatchedEventDefaultPrevented).toBe(true);
    expect(onInnerEscapeKeyDown).toHaveBeenCalledOnce();
    expect(onInnerOpenChange).toHaveBeenCalledOnce();
    expect(onInnerOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByTestId("inner-dialog")).toBeNull();
    expect(screen.queryByTestId("outer-dialog")).not.toBeNull();
    expect(onOuterEscapeKeyDown).not.toHaveBeenCalled();
    expect(onOuterOpenChange).not.toHaveBeenCalled();
  });

  it("closes only inner Dialog after arming when onOpenAutoFocus keeps focus on an outer Dialog button", async () => {
    const keydownTracker = trackDocumentKeydownListeners();
    const onOuterOpenChange = vi.fn();
    const onOuterEscapeKeyDown = vi.fn();
    const onInnerOpenChange = vi.fn();
    const onInnerEscapeKeyDown = vi.fn();

    const view = render(
      <PreventedAutoFocusNestedDialogs
        showInner={false}
        onOuterOpenChange={onOuterOpenChange}
        onOuterEscapeKeyDown={onOuterEscapeKeyDown}
        onInnerOpenChange={onInnerOpenChange}
        onInnerEscapeKeyDown={onInnerEscapeKeyDown}
        onInnerPreArmLayout={undefined}
      />,
    );
    await act(async () => {});
    expect(keydownTracker.captureActiveCount()).toBe(1);

    const outerButton = screen.getByRole("button", { name: "Outer action" });
    outerButton.focus();
    expect(document.activeElement).toBe(outerButton);

    const baselineCaptureAddCount = keydownTracker.captureAddCount();
    view.rerender(
      <PreventedAutoFocusNestedDialogs
        showInner
        onOuterOpenChange={onOuterOpenChange}
        onOuterEscapeKeyDown={onOuterEscapeKeyDown}
        onInnerOpenChange={onInnerOpenChange}
        onInnerEscapeKeyDown={onInnerEscapeKeyDown}
        onInnerPreArmLayout={undefined}
      />,
    );

    await act(async () => {});
    expect(keydownTracker.captureAddCount()).toBeGreaterThan(
      baselineCaptureAddCount,
    );
    expect(document.activeElement).toBe(outerButton);

    const escapeEvent = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      outerButton.dispatchEvent(escapeEvent);
    });

    expect(escapeEvent.defaultPrevented).toBe(true);
    expect(onInnerEscapeKeyDown).toHaveBeenCalledOnce();
    expect(onInnerOpenChange).toHaveBeenCalledOnce();
    expect(onInnerOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByTestId("inner-dialog")).toBeNull();
    expect(screen.queryByTestId("outer-dialog")).not.toBeNull();
    expect(onOuterEscapeKeyDown).not.toHaveBeenCalled();
    expect(onOuterOpenChange).not.toHaveBeenCalled();
  });

  it("dismisses Dialog on pre-arm Escape when a collapsed native dialog inside it has data-state=closed", async () => {
    const keydownTracker = trackDocumentKeydownListeners();
    const onOpenChange = vi.fn();
    const onEscapeKeyDown = vi.fn();
    const view = await renderSettledBackgroundTooltip(keydownTracker);

    const result = dispatchEscapeOnPreArmFocusIn({
      keydownTracker,
      matchDialog: () => true,
      resolveDispatchTarget: (_focusTarget, dialog) => {
        const button = dialog.querySelector(
          'dialog[open][data-state="closed"] button',
        );
        if (button === null) {
          throw new Error("Expected button inside collapsed native dialog");
        }
        return button;
      },
      isComposing: false,
      openDialog: () => {
        view.rerender(
          <WithBackgroundTooltip>
            <Dialog defaultOpen onOpenChange={onOpenChange}>
              <DialogContent onEscapeKeyDown={onEscapeKeyDown}>
                <DialogTitle>Dialog with collapsed native dialog</DialogTitle>
                <dialog open data-state="closed">
                  <button type="button">Collapsed content</button>
                </dialog>
              </DialogContent>
            </Dialog>
          </WithBackgroundTooltip>,
        );
      },
    });

    expect(result.sawFocusIn).toBe(true);
    expect(result.radixCaptureArmedAtDispatch).toBe(false);
    expect(onEscapeKeyDown).toHaveBeenCalledOnce();
    expect(onOpenChange).toHaveBeenCalledOnce();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(
      screen.queryByRole("dialog", {
        name: "Dialog with collapsed native dialog",
      }),
    ).toBeNull();
  });

  it("dismisses Dialog during pre-arm and after arming when a plain non-modal <dialog open> is inside DialogContent", async () => {
    const keydownTracker = trackDocumentKeydownListeners();
    const onPreArmOpenChange = vi.fn();
    const onPreArmEscapeKeyDown = vi.fn();
    const view = await renderSettledBackgroundTooltip(keydownTracker);

    const result = dispatchEscapeOnPreArmFocusIn({
      keydownTracker,
      matchDialog: () => true,
      resolveDispatchTarget: (_focusTarget, dialog) => {
        const button = dialog.querySelector("dialog[open] button");
        if (button === null) {
          throw new Error("Expected button inside plain open native dialog");
        }
        return button;
      },
      isComposing: false,
      openDialog: () => {
        view.rerender(
          <WithBackgroundTooltip>
            <Dialog defaultOpen onOpenChange={onPreArmOpenChange}>
              <DialogContent onEscapeKeyDown={onPreArmEscapeKeyDown}>
                <DialogTitle>Pre-arm plain native dialog</DialogTitle>
                <dialog open>
                  <button type="button">Plain dialog button</button>
                </dialog>
              </DialogContent>
            </Dialog>
          </WithBackgroundTooltip>,
        );
      },
    });

    expect(result.sawFocusIn).toBe(true);
    expect(result.radixCaptureArmedAtDispatch).toBe(false);
    expect(result.dispatchedEvent?.defaultPrevented).toBe(true);
    expect(onPreArmEscapeKeyDown).toHaveBeenCalledOnce();
    expect(onPreArmOpenChange).toHaveBeenCalledOnce();
    expect(onPreArmOpenChange).toHaveBeenCalledWith(false);
    expect(
      screen.queryByRole("dialog", { name: "Pre-arm plain native dialog" }),
    ).toBeNull();

    view.unmount();

    const onSettledOpenChange = vi.fn();
    const onSettledEscapeKeyDown = vi.fn();
    render(
      <Dialog defaultOpen onOpenChange={onSettledOpenChange}>
        <DialogContent onEscapeKeyDown={onSettledEscapeKeyDown}>
          <DialogTitle>Settled plain native dialog</DialogTitle>
          <dialog open>
            <button type="button">Plain dialog button</button>
          </dialog>
        </DialogContent>
      </Dialog>,
    );

    await act(async () => {});
    expect(keydownTracker.captureActiveCount()).toBe(1);

    const plainButton = screen.getByRole("button", {
      name: "Plain dialog button",
    });
    plainButton.focus();
    expect(document.activeElement).toBe(plainButton);

    const settledEscape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      plainButton.dispatchEvent(settledEscape);
    });

    expect(settledEscape.defaultPrevented).toBe(true);
    expect(onSettledEscapeKeyDown).toHaveBeenCalledOnce();
    expect(onSettledOpenChange).toHaveBeenCalledOnce();
    expect(onSettledOpenChange).toHaveBeenCalledWith(false);
    expect(
      screen.queryByRole("dialog", { name: "Settled plain native dialog" }),
    ).toBeNull();
  });

  it("does not dismiss Dialog on pre-arm Escape when an active native modal <dialog open data-state=open> is inside DialogContent", async () => {
    const keydownTracker = trackDocumentKeydownListeners();
    const onOpenChange = vi.fn();
    const onEscapeKeyDown = vi.fn();
    const view = await renderSettledBackgroundTooltip(keydownTracker);

    const result = dispatchEscapeOnPreArmFocusIn({
      keydownTracker,
      matchDialog: () => true,
      resolveDispatchTarget: (_focusTarget, dialog) => {
        const button = dialog.querySelector(
          'dialog[open][data-state="open"] button',
        );
        if (button === null) {
          throw new Error("Expected button inside active native modal dialog");
        }
        return button;
      },
      isComposing: false,
      openDialog: () => {
        view.rerender(
          <WithBackgroundTooltip>
            <Dialog defaultOpen onOpenChange={onOpenChange}>
              <DialogContent onEscapeKeyDown={onEscapeKeyDown}>
                <DialogTitle>Dialog with active native modal</DialogTitle>
                <dialog open data-state="open">
                  <button type="button">Native modal button</button>
                </dialog>
              </DialogContent>
            </Dialog>
          </WithBackgroundTooltip>,
        );
      },
    });

    expect(result.sawFocusIn).toBe(true);
    expect(result.radixCaptureArmedAtDispatch).toBe(false);
    expect(result.dispatchedEvent?.defaultPrevented).toBe(false);
    expect(onEscapeKeyDown).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("dialog", {
        name: "Dialog with active native modal",
      }),
    ).not.toBeNull();
  });

  it("routes Escape from armed outer Dialog through cancel and close fallback on top native modal <dialog>", async () => {
    const keydownTracker = trackDocumentKeydownListeners();
    const onOuterOpenChange = vi.fn();
    const onOuterEscapeKeyDown = vi.fn();

    render(
      <Dialog open onOpenChange={onOuterOpenChange}>
        <DialogContent
          data-testid="outer-dialog"
          onEscapeKeyDown={onOuterEscapeKeyDown}
        >
          <DialogTitle>Outer dialog</DialogTitle>
          <dialog open data-state="open" data-testid="native-modal-dialog">
            <button type="button">Native modal action</button>
          </dialog>
        </DialogContent>
      </Dialog>,
    );

    await act(async () => {});
    expect(keydownTracker.captureActiveCount()).toBe(1);

    const candidate = screen.getByTestId("native-modal-dialog");
    if (!(candidate instanceof HTMLDialogElement)) {
      throw new Error("Expected HTMLDialogElement for native modal dialog");
    }
    const nativeDialog = candidate;

    // Ensure the fallback path runs even if a newer DOM environment defines requestClose.
    if ("requestClose" in nativeDialog) {
      Object.defineProperty(nativeDialog, "requestClose", {
        configurable: true,
        value: undefined,
      });
    }
    const closeSpy = vi.fn(() => {
      nativeDialog.open = false;
    });
    Object.defineProperty(nativeDialog, "close", {
      configurable: true,
      value: closeSpy,
    });

    let shouldPreventCancel = true;
    const onCancel = vi.fn((event: Event) => {
      if (shouldPreventCancel) {
        event.preventDefault();
      }
    });
    nativeDialog.addEventListener("cancel", onCancel);

    const nativeButton = screen.getByRole("button", {
      name: "Native modal action",
    });
    const vetoedEscape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      nativeButton.dispatchEvent(vetoedEscape);
    });

    expect(vetoedEscape.defaultPrevented).toBe(true);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(closeSpy).not.toHaveBeenCalled();
    expect(nativeDialog.open).toBe(true);
    expect(onOuterEscapeKeyDown).not.toHaveBeenCalled();
    expect(onOuterOpenChange).not.toHaveBeenCalled();
    expect(screen.queryByTestId("outer-dialog")).not.toBeNull();

    shouldPreventCancel = false;
    const dismissEscape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      nativeButton.dispatchEvent(dismissEscape);
    });

    expect(dismissEscape.defaultPrevented).toBe(true);
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(closeSpy).toHaveBeenCalledOnce();
    expect(nativeDialog.open).toBe(false);
    expect(onOuterEscapeKeyDown).not.toHaveBeenCalled();
    expect(onOuterOpenChange).not.toHaveBeenCalled();
    expect(screen.queryByTestId("outer-dialog")).not.toBeNull();
  });

  it("ignores Safari post-compositionend IME Escape (keyCode=229) when routing from armed outer Dialog to top native modal <dialog>", async () => {
    const keydownTracker = trackDocumentKeydownListeners();
    const onOuterOpenChange = vi.fn();
    const onOuterEscapeKeyDown = vi.fn();

    render(
      <Dialog open onOpenChange={onOuterOpenChange}>
        <DialogContent
          data-testid="outer-dialog"
          onEscapeKeyDown={onOuterEscapeKeyDown}
        >
          <DialogTitle>Outer dialog</DialogTitle>
          <dialog open data-state="open" data-testid="native-modal-dialog">
            <button type="button">Native modal action</button>
          </dialog>
        </DialogContent>
      </Dialog>,
    );

    await act(async () => {});
    expect(keydownTracker.captureActiveCount()).toBe(1);

    const candidate = screen.getByTestId("native-modal-dialog");
    if (!(candidate instanceof HTMLDialogElement)) {
      throw new Error("Expected HTMLDialogElement for native modal dialog");
    }
    const nativeDialog = candidate;

    const requestCloseSpy = vi.fn();
    Object.defineProperty(nativeDialog, "requestClose", {
      configurable: true,
      value: requestCloseSpy,
    });
    const closeSpy = vi.fn();
    Object.defineProperty(nativeDialog, "close", {
      configurable: true,
      value: closeSpy,
    });

    const nativeButton = screen.getByRole("button", {
      name: "Native modal action",
    });
    const safariImeEscape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
      isComposing: false,
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- Safari reports post-compositionend IME Escape via keyCode 229; KeyboardEventInit has no non-deprecated equivalent
      keyCode: 229,
    });
    act(() => {
      nativeButton.dispatchEvent(safariImeEscape);
    });

    expect(safariImeEscape.isComposing).toBe(false);
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- Safari reports post-compositionend IME Escape via keyCode 229
    expect(safariImeEscape.keyCode).toBe(229);
    expect(requestCloseSpy).not.toHaveBeenCalled();
    expect(closeSpy).not.toHaveBeenCalled();
    expect(nativeDialog.open).toBe(true);
    expect(onOuterEscapeKeyDown).not.toHaveBeenCalled();
    expect(onOuterOpenChange).not.toHaveBeenCalled();
    expect(screen.queryByTestId("outer-dialog")).not.toBeNull();
  });

  it("routes Escape from armed outer Dialog through requestClose when available on top native modal <dialog>", async () => {
    const keydownTracker = trackDocumentKeydownListeners();
    const onOuterOpenChange = vi.fn();
    const onOuterEscapeKeyDown = vi.fn();

    render(
      <Dialog open onOpenChange={onOuterOpenChange}>
        <DialogContent
          data-testid="outer-dialog"
          onEscapeKeyDown={onOuterEscapeKeyDown}
        >
          <DialogTitle>Outer dialog</DialogTitle>
          <dialog open data-state="open" data-testid="native-modal-dialog">
            <button type="button">Native modal action</button>
          </dialog>
        </DialogContent>
      </Dialog>,
    );

    await act(async () => {});
    expect(keydownTracker.captureActiveCount()).toBe(1);

    const candidate = screen.getByTestId("native-modal-dialog");
    if (!(candidate instanceof HTMLDialogElement)) {
      throw new Error("Expected HTMLDialogElement for native modal dialog");
    }
    const nativeDialog = candidate;

    const closeSpy = vi.fn(() => {
      nativeDialog.open = false;
    });
    Object.defineProperty(nativeDialog, "close", {
      configurable: true,
      value: closeSpy,
    });

    const requestCloseSpy = vi.fn(() => {
      const cancelEvent = new Event("cancel", { cancelable: true });
      if (nativeDialog.dispatchEvent(cancelEvent) && nativeDialog.open) {
        nativeDialog.close();
      }
    });
    Object.defineProperty(nativeDialog, "requestClose", {
      configurable: true,
      value: requestCloseSpy,
    });

    let shouldPreventCancel = true;
    const onCancel = vi.fn((event: Event) => {
      if (shouldPreventCancel) {
        event.preventDefault();
      }
    });
    nativeDialog.addEventListener("cancel", onCancel);

    const nativeButton = screen.getByRole("button", {
      name: "Native modal action",
    });
    const vetoedEscape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      nativeButton.dispatchEvent(vetoedEscape);
    });

    expect(vetoedEscape.defaultPrevented).toBe(true);
    expect(requestCloseSpy).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(closeSpy).not.toHaveBeenCalled();
    expect(nativeDialog.open).toBe(true);
    expect(onOuterEscapeKeyDown).not.toHaveBeenCalled();
    expect(onOuterOpenChange).not.toHaveBeenCalled();
    expect(screen.queryByTestId("outer-dialog")).not.toBeNull();

    shouldPreventCancel = false;
    const dismissEscape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      nativeButton.dispatchEvent(dismissEscape);
    });

    expect(dismissEscape.defaultPrevented).toBe(true);
    expect(requestCloseSpy).toHaveBeenCalledTimes(2);
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(closeSpy).toHaveBeenCalledOnce();
    expect(nativeDialog.open).toBe(false);
    expect(onOuterEscapeKeyDown).not.toHaveBeenCalled();
    expect(onOuterOpenChange).not.toHaveBeenCalled();
    expect(screen.queryByTestId("outer-dialog")).not.toBeNull();
  });

  it("re-arms pre-arm Escape cleanly when DialogContent remounts after concealment", async () => {
    const keydownTracker = trackDocumentKeydownListeners();
    const onOpenChange = vi.fn();
    const onEscapeKeyDown = vi.fn();
    const view = await renderSettledBackgroundTooltip(keydownTracker);

    view.rerender(
      <WithBackgroundTooltip>
        <ConcealableControlledDialog
          concealed={false}
          onOpenChangeSpy={onOpenChange}
          onEscapeKeyDown={onEscapeKeyDown}
        />
      </WithBackgroundTooltip>,
    );

    await act(async () => {});
    expect(
      screen.queryByRole("dialog", { name: "Concealable dialog" }),
    ).not.toBeNull();
    expect(keydownTracker.bubbleActiveCount()).toBe(0);

    view.rerender(
      <WithBackgroundTooltip>
        <ConcealableControlledDialog
          concealed
          onOpenChangeSpy={onOpenChange}
          onEscapeKeyDown={onEscapeKeyDown}
        />
      </WithBackgroundTooltip>,
    );

    await act(async () => {});
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(keydownTracker.bubbleActiveCount()).toBe(0);
    expect(onOpenChange).not.toHaveBeenCalled();

    const result = dispatchEscapeOnPreArmFocusIn({
      keydownTracker,
      matchDialog: () => true,
      resolveDispatchTarget: (focusTarget) => focusTarget,
      isComposing: false,
      openDialog: () => {
        view.rerender(
          <WithBackgroundTooltip>
            <ConcealableControlledDialog
              concealed={false}
              onOpenChangeSpy={onOpenChange}
              onEscapeKeyDown={onEscapeKeyDown}
            />
          </WithBackgroundTooltip>,
        );
      },
    });

    expect(result.sawFocusIn).toBe(true);
    expect(result.radixCaptureArmedAtDispatch).toBe(false);
    expect(result.dispatchedEvent?.defaultPrevented).toBe(true);
    expect(onEscapeKeyDown).toHaveBeenCalledOnce();
    expect(onOpenChange).toHaveBeenCalledOnce();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(keydownTracker.bubbleActiveCount()).toBe(0);
  });
});
