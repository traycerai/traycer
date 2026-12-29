import * as React from "react";
import { Dialog as DialogPrimitive } from "radix-ui";

import { declineListSearchAutoFocus } from "@/hooks/ui/decline-list-search-autofocus";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { XIcon } from "lucide-react";
import { usePaneCloseAutoFocusGuard } from "@/components/epic-tabs/pane-visibility-context";
import { PaneFocusedContent } from "@/components/ui/pane-focused-content";
import { usePortalConcealed } from "@/components/ui/portal-concealment-context";
import { BackdropDimSource } from "@/components/ui/backdrop-dim-source";
import { useOverlayDragSuppressionRef } from "@/stores/layout/title-bar-drag-store";
import { useDialogSurfaceRef } from "@/components/ui/dialog-surfaces";
import {
  useOverlayFocusReturnWithCompletion,
  type OverlayActivation,
} from "@/components/ui/overlay-focus-return";

const OPEN_OVERLAY_SELECTOR = [
  '[role="dialog"][data-state="open"]',
  '[role="alertdialog"][data-state="open"]',
  '[role="menu"][data-state="open"]',
  '[role="listbox"][data-state="open"]',
  '[data-radix-menu-content]:not([data-state="closed"])',
  '[data-slot="popover-content"]:not([data-state="closed"])',
  '[data-slot="select-content"]:not([data-state="closed"])',
  '[data-slot="dropdown-menu-content"]:not([data-state="closed"])',
  '[data-slot="dropdown-menu-sub-content"]:not([data-state="closed"])',
  '[data-slot="context-menu-content"]:not([data-state="closed"])',
  '[data-slot="context-menu-sub-content"]:not([data-state="closed"])',
  '[data-slot="hover-card-content"][data-state="open"]',
  '[data-slot="sheet-content"]:not([data-state="closed"])',
  '[data-slot="drawer-content"]:not([data-state="closed"])',
].join(", ");

const NATIVE_OPEN_DIALOG_SELECTOR = 'dialog[open]:not([data-state="closed"])';

// A recovery flow can open several dialogs while the window prompt remains
// mounted at z-60. Keep their backdrops and content together above it.
const dialogLayers = {
  default: { overlay: undefined, content: undefined },
  // The layer of the window's own prompts, where the one opened last is on top.
  window: { overlay: "z-60", content: "z-60" },
  "above-window": { overlay: "z-65", content: "z-70" },
};
const DialogLayerContext =
  React.createContext<keyof typeof dialogLayers>("default");

export function AboveWindowDialogs(props: {
  readonly children: React.ReactNode;
}) {
  return (
    <DialogLayerContext value="above-window">
      {props.children}
    </DialogLayerContext>
  );
}

/**
 * Dialogs opened from a prompt that stays up. On the prompt's own layer they
 * are drawn above it, and a blocking modal that opens later is above both.
 */
export function WindowPromptDialogs(props: {
  readonly promptDrawn: boolean;
  readonly children: React.ReactNode;
}) {
  return (
    <DialogLayerContext value={props.promptDrawn ? "window" : "default"}>
      {props.children}
    </DialogLayerContext>
  );
}

const DialogDismissContext = React.createContext<(() => void) | null>(null);

interface PreArmMountPhase {
  readonly node: HTMLDivElement;
  readonly stage: "mounted" | "arming";
}

interface PreArmEntry {
  readonly node: HTMLDivElement;
  readonly handleEscape: (event: KeyboardEvent) => void;
}

interface MaybeCloseableDialog {
  readonly open: boolean;
  readonly dispatchEvent: (event: Event) => boolean;
  readonly requestClose?: () => void;
  readonly close?: () => void;
}

const activePreArmEntries: PreArmEntry[] = [];

function removePreArmEntry(entry: PreArmEntry): void {
  const index = activePreArmEntries.lastIndexOf(entry);
  if (index !== -1) {
    activePreArmEntries.splice(index, 1);
  }
}

/**
 * Only a native modal `<dialog>` (opened via `showModal()`, or marked
 * `data-state="open"` for environments without `:modal` such as jsdom/older
 * WebKit) owns Escape. A plain non-modal `<dialog open>` does not handle
 * Escape by default and must not veto an enclosing Radix dialog.
 */
function isNativeModalDialog(element: Element): element is HTMLDialogElement {
  if (element.localName !== "dialog" || !element.hasAttribute("open")) {
    return false;
  }
  if (element.getAttribute("data-state") === "closed") {
    return false;
  }
  try {
    if (element.matches(":modal")) {
      return true;
    }
  } catch {
    // Older WebKit and jsdom do not support the `:modal` pseudo-class.
  }
  return element.getAttribute("data-state") === "open";
}

function requestNativeDialogClose(dialog: MaybeCloseableDialog): void {
  if (typeof dialog.requestClose === "function") {
    dialog.requestClose();
    return;
  }
  const cancelEvent = new Event("cancel", { cancelable: true });
  if (
    dialog.dispatchEvent(cancelEvent) &&
    dialog.open &&
    typeof dialog.close === "function"
  ) {
    dialog.close();
  }
}

function isOverlayAbove(baseNode: Element, candidateNode: Element): boolean {
  if (candidateNode === baseNode) return false;
  if (baseNode.contains(candidateNode)) return true;
  return (
    (baseNode.compareDocumentPosition(candidateNode) &
      Node.DOCUMENT_POSITION_FOLLOWING) !==
    0
  );
}

function findSupersedingPreArmEntry(
  currentNode: HTMLDivElement,
  ownerDocument: Document,
): PreArmEntry | null {
  for (let i = activePreArmEntries.length - 1; i >= 0; i -= 1) {
    const entry = activePreArmEntries[i];
    if (entry.node.ownerDocument !== ownerDocument) continue;
    if (
      !entry.node.isConnected ||
      entry.node.getAttribute("data-state") !== "open"
    ) {
      continue;
    }
    if (!isOverlayAbove(currentNode, entry.node)) continue;
    return entry;
  }
  return null;
}

function findClosestEscapeOverlay(start: Element): Element | null {
  let current: Element | null = start;
  while (current !== null) {
    if (
      current.matches(OPEN_OVERLAY_SELECTOR) ||
      isNativeModalDialog(current)
    ) {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

function isTargetInOverlayAbove(
  contentNode: HTMLElement,
  target: EventTarget | null,
): boolean {
  if (!(target instanceof Element)) return false;
  const targetOverlay = findClosestEscapeOverlay(target);
  return targetOverlay !== null && isOverlayAbove(contentNode, targetOverlay);
}

function findTopOverlayAbove(contentNode: HTMLElement): Element | null {
  const doc = contentNode.ownerDocument;
  let topOverlay: Element | null = null;
  const consider = (candidate: Element): void => {
    if (!isOverlayAbove(contentNode, candidate)) return;
    if (topOverlay === null || isOverlayAbove(topOverlay, candidate)) {
      topOverlay = candidate;
    }
  };
  for (const overlay of doc.querySelectorAll(OPEN_OVERLAY_SELECTOR)) {
    consider(overlay);
  }
  for (const dialog of doc.querySelectorAll(NATIVE_OPEN_DIALOG_SELECTOR)) {
    if (isNativeModalDialog(dialog)) {
      consider(dialog);
    }
  }
  return topOverlay;
}

function isImeComposingKeydown(event: KeyboardEvent): boolean {
  return (
    event.isComposing ||
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- Safari reports post-compositionend IME Escape with isComposing already false; only keyCode 229 marks it, and there is no non-deprecated spelling
    event.keyCode === 229
  );
}

function shouldDismissAfterCallerHandler(
  event: KeyboardEvent,
  onEscapeKeyDown: ((event: KeyboardEvent) => void) | undefined,
): boolean {
  onEscapeKeyDown?.(event);
  return !event.defaultPrevented;
}

/**
 * Bridges the mount-to-arm window in Radix's `DismissableLayer`.
 *
 * When another `DismissableLayer` is already present (e.g. a fading tooltip or
 * an outer dialog), `DismissableLayer` registers its capture-phase `Escape`
 * listener only on its third commit (`ref` -> `setNode` -> `context.layers.add`
 * + `dispatchUpdate` -> `isHighestLayer` effect), whereas `FocusScope` focuses
 * the dialog before that third commit. A key pressed in between would either be
 * dropped or caught by an already-armed outer dialog.
 *
 * This hook attaches a bubble-phase `keydown` fallback synchronously on content
 * mount, tracks active pre-arm dialogs so an already-armed outer dialog
 * delegates capture-phase `Escape` to a newly mounted inner dialog (and yields
 * to any newer open overlay above it, routing close requests to a top native
 * modal dialog when Radix's capture listener must cancel `keydown`), and
 * advances a two-step phase (`mounted` -> `arming`) in passive effects so the
 * fallback detaches right after Radix arms. Events already handled by Radix or
 * by pre-arm delegation are tracked in WeakSets so caller `onEscapeKeyDown` and
 * dismissal never fire twice.
 */
function usePreArmEscapeDismiss(options: {
  readonly contentRef: React.RefCallback<HTMLDivElement>;
  readonly onEscapeKeyDown: ((event: KeyboardEvent) => void) | undefined;
  readonly requestClose: (() => void) | null;
}): {
  readonly ref: React.RefCallback<HTMLDivElement>;
  readonly onEscapeKeyDown: (event: KeyboardEvent) => void;
} {
  const onEscapeKeyDownRef = React.useRef(options.onEscapeKeyDown);
  const requestCloseRef = React.useRef(options.requestClose);
  React.useLayoutEffect(() => {
    onEscapeKeyDownRef.current = options.onEscapeKeyDown;
    requestCloseRef.current = options.requestClose;
  }, [options.onEscapeKeyDown, options.requestClose]);

  const currentNodeRef = React.useRef<HTMLDivElement | null>(null);
  const handledByRadixRef = React.useRef<WeakSet<KeyboardEvent>>(new WeakSet());
  const handledByPreArmRef = React.useRef<WeakSet<KeyboardEvent>>(
    new WeakSet(),
  );
  const disarmedNodesRef = React.useRef<WeakSet<HTMLDivElement>>(new WeakSet());
  const lastStartedNodeRef = React.useRef<HTMLDivElement | null>(null);
  const detachPreArmRef = React.useRef<(() => void) | null>(null);
  const [phase, setPhase] = React.useState<PreArmMountPhase | null>(null);

  React.useEffect(() => () => detachPreArmRef.current?.(), []);

  const handleRadixEscapeKeyDown = React.useCallback((event: KeyboardEvent) => {
    const currentNode = currentNodeRef.current;
    if (currentNode !== null) {
      const supersedingEntry = findSupersedingPreArmEntry(
        currentNode,
        currentNode.ownerDocument,
      );
      if (supersedingEntry !== null) {
        supersedingEntry.handleEscape(event);
        if (!event.defaultPrevented) {
          event.preventDefault();
          const topOverlayAbove = findTopOverlayAbove(currentNode);
          if (
            !isImeComposingKeydown(event) &&
            topOverlayAbove !== null &&
            isNativeModalDialog(topOverlayAbove)
          ) {
            requestNativeDialogClose(topOverlayAbove);
          }
        }
        return;
      }
      const topOverlayAbove = findTopOverlayAbove(currentNode);
      if (
        topOverlayAbove !== null ||
        isTargetInOverlayAbove(currentNode, event.target)
      ) {
        if (!event.defaultPrevented) {
          event.preventDefault();
          if (
            !isImeComposingKeydown(event) &&
            topOverlayAbove !== null &&
            isNativeModalDialog(topOverlayAbove)
          ) {
            requestNativeDialogClose(topOverlayAbove);
          }
        }
        return;
      }
    }
    handledByRadixRef.current.add(event);
    onEscapeKeyDownRef.current?.(event);
  }, []);

  const registerPreArmNode = React.useCallback((node: HTMLDivElement) => {
    if (
      disarmedNodesRef.current.has(node) ||
      requestCloseRef.current === null
    ) {
      return () => undefined;
    }

    detachPreArmRef.current?.();
    const doc = node.ownerDocument;
    const handlePreArmKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (isImeComposingKeydown(event)) return;
      if (event.defaultPrevented) return;
      if (handledByRadixRef.current.has(event)) return;
      if (handledByPreArmRef.current.has(event)) return;
      if (!node.isConnected || node.getAttribute("data-state") !== "open") {
        return;
      }
      if (isTargetInOverlayAbove(node, event.target)) return;
      if (findTopOverlayAbove(node) !== null) return;

      handledByPreArmRef.current.add(event);
      if (shouldDismissAfterCallerHandler(event, onEscapeKeyDownRef.current)) {
        event.preventDefault();
        requestCloseRef.current?.();
      }
    };

    const entry: PreArmEntry = {
      node,
      handleEscape: handlePreArmKeyDown,
    };
    activePreArmEntries.push(entry);
    doc.addEventListener("keydown", handlePreArmKeyDown);
    const detach = () => {
      removePreArmEntry(entry);
      doc.removeEventListener("keydown", handlePreArmKeyDown);
      if (detachPreArmRef.current === detach) {
        detachPreArmRef.current = null;
      }
    };
    detachPreArmRef.current = detach;

    if (lastStartedNodeRef.current !== node) {
      lastStartedNodeRef.current = node;
      setPhase({ node, stage: "mounted" });
    }

    return detach;
  }, []);

  React.useEffect(() => {
    if (phase === null || !phase.node.isConnected) return;
    if (phase.stage === "mounted") {
      let cancelled = false;
      const targetNode = phase.node;
      queueMicrotask(() => {
        if (cancelled || !targetNode.isConnected) return;
        setPhase({ node: targetNode, stage: "arming" });
      });
      return () => {
        cancelled = true;
      };
    }
    disarmedNodesRef.current.add(phase.node);
    detachPreArmRef.current?.();
  }, [phase]);

  const { contentRef } = options;
  const composedRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      if (node === null) {
        currentNodeRef.current = null;
        detachPreArmRef.current?.();
        return contentRef(null);
      }
      currentNodeRef.current = node;
      const releaseContent = contentRef(node);
      const releasePreArm = registerPreArmNode(node);
      return () => {
        if (currentNodeRef.current === node) {
          currentNodeRef.current = null;
        }
        releasePreArm();
        if (typeof releaseContent === "function") {
          releaseContent();
        } else {
          contentRef(null);
        }
      };
    },
    [contentRef, registerPreArmNode],
  );

  return {
    ref: composedRef,
    onEscapeKeyDown: handleRadixEscapeKeyDown,
  };
}

function Dialog({
  open,
  defaultOpen = false,
  onOpenChange,
  ...props
}: Omit<React.ComponentProps<typeof DialogPrimitive.Root>, "onOpenChange"> & {
  onOpenChange?: (open: boolean) => void;
}) {
  const controlled = open !== undefined;
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const isOpen = controlled ? open : uncontrolledOpen;

  const isOpenRef = React.useRef(isOpen);
  const onOpenChangeRef = React.useRef(onOpenChange);
  React.useLayoutEffect(() => {
    isOpenRef.current = isOpen;
    onOpenChangeRef.current = onOpenChange;
  }, [isOpen, onOpenChange]);

  const handleOpenChange = React.useCallback(
    (next: boolean) => {
      if (!controlled) {
        if (next === isOpenRef.current) return;
        isOpenRef.current = next;
        setUncontrolledOpen(next);
      }
      onOpenChangeRef.current?.(next);
    },
    [controlled],
  );

  const requestClose = React.useCallback(() => {
    if (!isOpenRef.current) return;
    if (!controlled) {
      isOpenRef.current = false;
      setUncontrolledOpen(false);
    }
    onOpenChangeRef.current?.(false);
  }, [controlled]);

  return (
    <DialogDismissContext.Provider value={requestClose}>
      <DialogPrimitive.Root
        data-slot="dialog"
        {...props}
        open={isOpen}
        onOpenChange={handleOpenChange}
      />
    </DialogDismissContext.Provider>
  );
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogOverlay({
  className,
  backdrop = "blur",
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay> & {
  readonly backdrop?: "blur" | "scrim";
}) {
  const scrim = backdrop === "scrim";
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      data-backdrop={backdrop}
      className={cn(
        "fixed inset-0 isolate z-50 duration-100 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
        scrim
          ? "bg-black/40 pointer-coarse:touch-chrome"
          : "bg-black/10 supports-backdrop-filter:backdrop-blur-xs",
        className,
      )}
      {...props}
    >
      <BackdropDimSource strength={scrim ? "40" : "10"} />
    </DialogPrimitive.Overlay>
  );
}

function DialogContent({
  ref,
  className,
  children,
  showCloseButton = true,
  closeDisabled = false,
  layout = "padded",
  fillsScreen = false,
  appearance = "default",
  onCloseAutoFocus,
  onFocusReturnComplete,
  returnFocusTo,
  onEscapeKeyDown,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  onFocusReturnComplete?: () => void;
  /**
   * The control whose activation opened this dialog, for a dialog opened by
   * setting `open` rather than through a `DialogTrigger`. Closing returns
   * focus to it whether or not the activation focused it (a tap or click in
   * WebKit does not).
   */
  returnFocusTo?: HTMLElement | OverlayActivation | null;
  showCloseButton?: boolean;
  /** The close button shown but not pressable, while closing would lose work in flight. */
  closeDisabled?: boolean;
  /**
   * `padded` is one padded box - the dialog's own `p-4 gap-4`, with the footer
   * negative-margining out to the edges for its band.
   *
   * `banded` is a header band, a body and a footer band, each edge to edge
   * with its own padding. Thirty-one of this component's fifty-six call sites
   * were assembling it from `p-0 gap-0` here plus a band hand-written on
   * `DialogHeader` / `DialogFooter`, and they disagreed with each other:
   * `px-5` in fourteen places and `px-6` in twelve, `border-border/40` in
   * nine and `/70` in four, `bg-foreground/2` in five and `/3` in five. One
   * name for the composition is what settles that.
   */
  layout?: "padded" | "banded";
  /** All of the screen the app has, without round corners, as on a phone. */
  fillsScreen?: boolean;
  /**
   * `touch-menu`: phone long-press dialog — plain dark scrim without backdrop
   * blur, ~77% width capped cleanly, small corner radius, and soft elevation.
   */
  appearance?: "default" | "touch-menu";
}) {
  // Dialog roots retain their logical open state so operation/staging state
  // survives split focus changes. A modal dialog kept mounted in the background
  // would keep aria-hiding + scroll-locking the focused split partner, so an
  // unfocused pane un-presents by unmounting only what its portal holds
  // (`PaneFocusedContent`).
  const handleCloseAutoFocus = usePaneCloseAutoFocusGuard(onCloseAutoFocus);
  // A concealed region's dialog un-presents the same way an unfocused pane's
  // does: a portal's DOM escapes the region's own concealment (see
  // `portal-concealment-context`), so the portal unmounts while the root
  // keeps its open state and the owner keeps any staged form state, ready to
  // re-present when the region returns.
  const concealed = usePortalConcealed();
  const requestClose = React.useContext(DialogDismissContext);
  const layer = dialogLayers[React.useContext(DialogLayerContext)];
  const contentRef = useDialogSurfaceRef(useOverlayDragSuppressionRef(ref));
  const { ref: focusReturnRef, onCloseAutoFocus: returnFocusOnClose } =
    useOverlayFocusReturnWithCompletion(
      contentRef,
      handleCloseAutoFocus,
      onFocusReturnComplete,
      returnFocusTo ?? null,
    );
  const { ref: preArmContentRef, onEscapeKeyDown: handleRadixEscapeKeyDown } =
    usePreArmEscapeDismiss({
      contentRef: focusReturnRef,
      onEscapeKeyDown,
      requestClose,
    });
  if (concealed) return null;
  const touchMenu = appearance === "touch-menu";
  // One wrapper each: Radix waits for the exit animation of every child of the
  // portal by itself, and one wrapper around both would hide the two from it.
  return (
    <DialogPortal>
      <PaneFocusedContent>
        <DialogOverlay
          className={layer.overlay}
          backdrop={touchMenu ? "scrim" : "blur"}
        />
      </PaneFocusedContent>
      <PaneFocusedContent>
        <DialogPrimitive.Content
          ref={preArmContentRef}
          data-slot="dialog-content"
          data-layout={layout}
          data-fills-screen={fillsScreen || undefined}
          data-appearance={appearance}
          data-close-button={showCloseButton ? "true" : "false"}
          className={cn(
            // `top-safe-center-y` / `left-safe-center-x`, not `top-1/2` /
            // `left-1/2`: a fixed element centres on the viewport, which on a
            // phone includes the strips the app never paints into - the status
            // bar above, and the sensor housing on one side in landscape. Both
            // collapse to the halfway marks wherever the insets are zero.
            //
            // `max-w-safe-dvw` caps the width against the same region. It is
            // unmodified so a caller's `sm:max-w-*` still wins at width; a caller
            // that sets an UNMODIFIED `max-w-*` displaces it, which is what the
            // contract test watches for.
            //
            // `grid-cols-1`, not the bare `grid` the shadcn source ships: a
            // bare grid's one column is `auto`, which grows to the widest
            // unbreakable line in the dialog - a launch command, a stack frame's
            // bundle URL - and widens the whole box past its `w-*`. Any caller
            // that also put `overflow-y-auto` on the box then got a horizontal
            // scrollbar, and a trackpad swipe shifted every band and the close
            // button with it (the profile edit dialog shipped that in desktop
            // v1.3.0). `grid-cols-1` is `minmax(0, 1fr)`, which pins the column
            // to the box. `overflow-x-hidden` keeps that pin when a caller
            // switches the box to `flex` so a list can shrink.
            //
            // The height cap is the safe viewport: `--spacing-safe-dvh` is
            // `100dvh` minus the top inset and the keyboard, and the bottom
            // inset comes off here. Radix Dialog does not publish an
            // available-height variable. `overflow-y-auto` is the fallback so a
            // caller that does not split header and footer can still reach
            // every control. A caller that pins them adds `flex flex-col` (it
            // displaces `grid`) and `min-h-0 overflow-y-auto` on the body.
            // A caller's own unprefixed `max-h-*` displaces this cap.
            "group/dialog-content fixed top-safe-center-y left-safe-center-x z-50 grid max-h-[calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom))] min-h-0 grid-cols-1 w-full max-w-[min(calc(100%-2rem),var(--safe-area-width))] -translate-x-1/2 -translate-y-1/2 gap-4 overflow-x-hidden overflow-y-auto rounded-xl bg-popover p-4 text-ui-sm text-popover-foreground ring-1 ring-foreground/10 duration-100 outline-none sm:max-w-sm data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
            // The bands carry the padding, so the box carries none.
            layout === "banded" && "gap-0 p-0",
            // Its foot clears the lower edge of the screen (`DialogFooter`).
            fillsScreen &&
              "h-safe-dvh max-h-none w-safe-dvw max-w-none rounded-none ring-0 sm:max-w-none",
            touchMenu &&
              "pointer-coarse:touch-chrome max-h-[calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom)-2rem)] w-[77%] max-w-[min(22rem,var(--safe-area-width))] rounded-md shadow-xl sm:max-w-[min(22rem,var(--safe-area-width))]",
            className,
            layer.content,
          )}
          onOpenAutoFocus={declineListSearchAutoFocus}
          onCloseAutoFocus={returnFocusOnClose}
          {...props}
          onEscapeKeyDown={handleRadixEscapeKeyDown}
        >
          {children}
          {showCloseButton ? (
            <DialogPrimitive.Close data-slot="dialog-close" asChild>
              <Button
                variant="ghost"
                className="absolute top-2 right-2"
                size="icon-sm"
                disabled={closeDisabled}
              >
                <XIcon />
                <span className="sr-only">Close</span>
              </Button>
            </DialogPrimitive.Close>
          ) : null}
        </DialogPrimitive.Content>
      </PaneFocusedContent>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn(
        "flex shrink-0 flex-col gap-2",
        // The close button is `absolute top-2 right-2 size-7` on the content,
        // so it ends 2.25rem in from the edge. A title line must stop before
        // it, not run under it: a padded dialog's `p-4` leaves 1rem, so the
        // header adds `pr-8` while the button is shown; a banded header band
        // runs under the button whatever the caller chose, so it always
        // carries `pr-12`.
        "group-data-[close-button=true]/dialog-content:pr-8",
        "group-data-[layout=banded]/dialog-content:border-b group-data-[layout=banded]/dialog-content:px-5 group-data-[layout=banded]/dialog-content:py-4 group-data-[layout=banded]/dialog-content:pr-12",
        "group-data-[appearance=touch-menu]/dialog-content:px-4 group-data-[appearance=touch-menu]/dialog-content:py-3.5 group-data-[appearance=touch-menu]/dialog-content:pr-4",
        className,
      )}
      {...props}
    />
  );
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean;
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        // `bg-foreground/5`, not `bg-muted/50`: the footer band renders on
        // `DialogContent`'s own `bg-popover`, and every preset dark theme
        // defines `--muted` equal to `--popover`, so the band used to
        // disappear in all of them and leave only `border-t`. See
        // `ui/skeleton.tsx` for the token collapse in full.
        "-mx-4 -mb-4 flex shrink-0 flex-col-reverse gap-2 rounded-b-xl border-t bg-foreground/5 p-4 sm:flex-row sm:justify-end",
        // A banded dialog's content has no padding to escape, so the footer is
        // already at the edges and sets its own band rhythm.
        "group-data-[layout=banded]/dialog-content:mx-0 group-data-[layout=banded]/dialog-content:mb-0 group-data-[layout=banded]/dialog-content:px-5 group-data-[layout=banded]/dialog-content:py-3",
        "group-data-fills-screen/dialog-content:rounded-none group-data-fills-screen/dialog-content:pb-safe-bottom-gutter",
        // Said again for a banded one, whose own padding would win.
        "group-data-[layout=banded]/dialog-content:group-data-fills-screen/dialog-content:pb-safe-bottom-gutter",
        className,
      )}
      {...props}
    >
      {children}
      {showCloseButton ? (
        <DialogPrimitive.Close asChild>
          <Button variant="outline">Close</Button>
        </DialogPrimitive.Close>
      ) : null}
    </div>
  );
}

const DIALOG_TITLE_SIZE = {
  sm: "text-ui-sm",
  default: "text-ui",
  lg: "text-ui-lg",
} as const;

function DialogTitle({
  className,
  size = "default",
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title> & {
  /**
   * Six sites wanted a title that was not the default rank - three smaller
   * (a fullscreen viewer's filename), three larger (a full-page composer) -
   * and wrote `text-ui-sm` / `text-ui-lg` to get it. Five more wrote
   * `text-base`, which is the same 1rem the default already sets.
   */
  size?: keyof typeof DIALOG_TITLE_SIZE;
}) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        // `font-semibold` and `leading-snug` are what 22 and 15 of the 60 title
        // sites were adding back; `leading-none` is too tight for a title that
        // wraps, which is most of them.
        "font-heading leading-snug font-semibold",
        DIALOG_TITLE_SIZE[size],
        className,
      )}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "max-w-[72ch] text-ui-sm leading-relaxed text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
};
