import {
  useCallback,
  useId,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { SquareArrowOutUpRight, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  dialogContentInertToPointer,
  interactionStartedOnOverlay,
} from "@/components/layout/dialogs/dialog-outside-guard";
import { BackdropDimSource } from "@/components/ui/backdrop-dim-source";
import { useOverlayFocusReturn } from "@/components/ui/overlay-focus-return";
import { useDialogSurfaceRef } from "@/components/ui/dialog-surfaces";
import { useTitleBarDragSuppression } from "@/stores/layout/title-bar-drag-store";

interface PromotableModalPromote {
  readonly ariaLabel: string;
  readonly testId: string;
  readonly onPromote: () => void;
}

interface PromotableModalFrameProps {
  readonly icon: ReactNode;
  readonly title: string;
  /** Sizing for the centered frame (the rest of the chrome is shared). */
  readonly contentClassName: string;
  /** Extra `data-*` attributes spread onto the content (debug/test hooks). */
  readonly dataAttributes: Record<string, string>;
  /** Controls the body places in the title bar, before Promote and Close; `null` for none. */
  readonly headerActions: ReactNode;
  /** The title bar's "Open as tab" button; `null` for a surface that is only a modal. */
  readonly promote: PromotableModalPromote | null;
  readonly closeTestId: string;
  readonly onClose: () => void;
  /**
   * The dialog's Escape hook. `preventDefault()` keeps the modal open — for a
   * body that consumed the key itself.
   */
  readonly onEscapeKeyDown: (event: KeyboardEvent) => void;
  /**
   * Whether opening moves focus into the frame. `false` leaves focus where it
   * is, for a caller whose focus belongs to a surface outside the frame.
   */
  readonly focusOnOpen: boolean;
  readonly children: ReactNode;
}

// `top-safe-center-y` / `left-safe-center-x`, not the halfway marks: a fixed
// frame centres on the viewport, which on a phone includes the strips the app
// never paints into - the status bar above, and the sensor housing on one side
// in landscape. The horizontal centre is displaced by half the DIFFERENCE
// between the two side insets, not by half of one of them, because only one
// side carries the housing at a time.
//
// `max-w-safe-dvw` caps the width against the same region: a caller sizing the
// frame to the full window (`w-safe-dvw`) is already inside it, but one asking
// for a viewport fraction is not. Both collapse to their plain equivalents
// wherever the insets are zero.
const FRAME_CONTENT_CLASS =
  "fixed top-safe-center-y left-safe-center-x z-50 flex max-w-safe-dvw -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl bg-background text-foreground ring-1 ring-foreground/10 shadow-2xl duration-100 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95";

/**
 * Brings Tab round from one end of the frame to the other while a part of it
 * is `inert`. Radix does so from the outermost control it finds, but counts
 * the inert ones, which never have the keyboard: Tab then stays where it is.
 */
function bringTabRoundInertParts(
  event: ReactKeyboardEvent<HTMLDivElement>,
): void {
  const frame = event.currentTarget;
  if (event.key !== "Tab" || frame.querySelector("[inert]") === null) return;
  const stops = [...frame.querySelectorAll<HTMLElement>("*")].filter(
    (element) =>
      element.tabIndex >= 0 &&
      !element.matches(":disabled") &&
      element.closest("[inert]") === null &&
      element.getClientRects().length > 0,
  );
  const first = stops.at(0);
  const last = stops.at(-1);
  if (document.activeElement !== (event.shiftKey ? first : last)) return;
  event.preventDefault();
  (event.shiftKey ? last : first)?.focus();
}

/**
 * Shared floating-modal chrome for the system overlays (Settings, History):
 * dimmed overlay, centered frame, and a title bar with Close and, for a
 * surface that can also be a tab (Settings, History), "Open as tab". Callers supply the
 * sizing and body.
 *
 * Render inside a `<DialogPrimitive.Root>` whose open state the caller owns.
 */
export function PromotableModalFrame(
  props: PromotableModalFrameProps,
): ReactNode {
  const overlayRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const setContentNode = useCallback((node: HTMLDivElement | null) => {
    contentRef.current = node;
  }, []);
  // Settings and History open from a shortcut, the palette or a menu, never
  // from a trigger. The frame outlives the content Radix remounts when the
  // theme editor flips modality, so the place to return to does too.
  const surfaceRef = useDialogSurfaceRef(setContentNode);
  const { ref: focusReturnRef, onCloseAutoFocus: returnFocusOnClose } =
    useOverlayFocusReturn(surfaceRef, undefined);
  // The frame is 80% of the window, so it lies over the side strip's and the
  // header's window-drag regions. Electron resolves those at the OS level,
  // before the DOM: a press on the frame where a drag region sits underneath
  // moves the window and never reaches the frame (Settings' Host rows, in the
  // frame's bottom-left corner, were unclickable over the strip's drag
  // spacer). The frame mounts only while open, so holding a suppressor for
  // its lifetime drops those regions to no-drag exactly while it is up.
  useTitleBarDragSuppression(`promotable-modal:${useId()}`, true);
  // Sampled in the overlay's onPointerDown: while a nested layer (the
  // tier-filter/sort dropdown) is open, the dialog Content is pointer-events:none,
  // so the overlay is the hit-target for EVERY click-out - and the dialog's
  // outside-dismissal is deferred to the subsequent click, after the dropdown has
  // already closed. Only this pointerdown-time sample can tell "dismissing the
  // dropdown" apart from a genuine backdrop click; see dialog-outside-guard.ts.
  const nestedLayerOwnedPointerDownRef = useRef(false);
  // A genuine backdrop click still closes the modal; any outside-dismissal whose
  // gesture did not start on the overlay, or started while a nested layer held
  // the pointer, is left to that inner layer - it must not close the whole modal.
  // Escape is deliberately NOT guarded here: Radix routes it to the top layer,
  // so the first Escape closes an open dropdown and the next closes the modal.
  // The one exception is the caller's to make, through `onEscapeKeyDown`.
  const preventUnlessGenuineBackdropGesture = (event: {
    readonly detail: { readonly originalEvent: Event };
    readonly preventDefault: () => void;
  }): void => {
    if (
      nestedLayerOwnedPointerDownRef.current ||
      !interactionStartedOnOverlay(
        event.detail.originalEvent,
        overlayRef.current,
      )
    ) {
      event.preventDefault();
    }
  };
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay
        ref={overlayRef}
        data-slot="dialog-overlay"
        className="fixed inset-0 isolate z-50 bg-black/30 transition-opacity duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0"
        onPointerDown={() => {
          nestedLayerOwnedPointerDownRef.current = dialogContentInertToPointer(
            contentRef.current,
          );
        }}
      >
        <BackdropDimSource strength="30" />
      </DialogPrimitive.Overlay>
      <DialogPrimitive.Content
        ref={focusReturnRef}
        data-slot="dialog-content"
        aria-describedby={undefined}
        className={cn(FRAME_CONTENT_CLASS, props.contentClassName)}
        // The frame takes focus itself. Radix would give it to the first
        // control, which is a title-bar button (Settings' Previous track), and
        // that button's tooltip opens on focus as if it had been pressed. The
        // first Tab still reaches the title bar.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (props.focusOnOpen) contentRef.current?.focus();
        }}
        onCloseAutoFocus={returnFocusOnClose}
        onPointerDownOutside={preventUnlessGenuineBackdropGesture}
        onInteractOutside={preventUnlessGenuineBackdropGesture}
        onEscapeKeyDown={props.onEscapeKeyDown}
        onKeyDown={bringTabRoundInertParts}
        {...props.dataAttributes}
      >
        <header className="@container/title-strip flex shrink-0 items-center gap-2 border-b border-border/60 bg-secondary px-4 py-2">
          {props.icon}
          <DialogPrimitive.Title
            data-slot="dialog-title"
            className="font-heading text-ui leading-none font-medium"
          >
            {props.title}
          </DialogPrimitive.Title>
          <div className="ml-auto flex min-w-0 items-center gap-1">
            {props.headerActions}
            {/* No promote on phones: below md the modal is already
                full-screen. */}
            {props.promote === null ? null : (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="max-md:hidden"
                aria-label={props.promote.ariaLabel}
                data-testid={props.promote.testId}
                onClick={props.promote.onPromote}
              >
                <SquareArrowOutUpRight />
              </Button>
            )}
            <DialogPrimitive.Close asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Close"
                data-testid={props.closeTestId}
                onClick={props.onClose}
              >
                <X />
              </Button>
            </DialogPrimitive.Close>
          </div>
        </header>
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {props.children}
        </div>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}
