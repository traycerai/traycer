import {
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  autoUpdate,
  computePosition,
  flip,
  offset,
  shift,
} from "@floating-ui/dom";
import { PencilLine, TextQuote } from "lucide-react";
import { usePaneFocused } from "@/components/epic-tabs/pane-visibility-context";
import { chatBottomOverlayClampedRect } from "@/components/chat/chat-scroll-region-geometry";
import { cn } from "@/lib/utils";
import { firstLineRect, firstVisibleLineRect } from "./quote-anchor-rect";
import type { QuoteSelectionSnapshot } from "./use-quote-selection";

interface QuoteSelectionPopoverProps {
  readonly snapshot: QuoteSelectionSnapshot;
  /** Puts the snapshot where this transcript's quotes go (`QuoteSinkContext`). */
  readonly onQuote: ((snapshot: QuoteSelectionSnapshot) => boolean) | null;
  readonly chatLabel?: string;
  readonly chatIcon?: ReactNode;
  readonly onAnswer?: ((snapshot: QuoteSelectionSnapshot) => void) | null;
  readonly onDismiss: () => void;
  /** Called once the quote is placed, before the dismissal. */
  readonly onQuoted: () => void;
  /** The scrollable transcript container: the popover is clipped to its bounds
   *  and rides the visible portion of a selection that scrolls past its start. */
  readonly boundaryRef: RefObject<HTMLElement | null>;
  /** Composer/queue dock height overlaying the bottom of `boundaryRef`'s
   *  region - passed as a value, not read from the
   *  DOM, so the clamp recomputes when the dock resizes while the popover is
   *  already open even though that doesn't resize the boundary element itself. */
  readonly bottomOverlayInsetPx: number;
}

/**
 * The floating quote affordance above a validated selection. Deliberately a
 * MINIMAL non-modal portal: no `<dialog>`, no autofocus, no focus trap, no
 * focus restoration. Only the positioning idiom of `FloatingDraftPopover` is
 * reused (Floating UI `computePosition` + `autoUpdate`).
 *
 * Focus contract: mounting this must not change `document.activeElement`, and
 * the button's `mousedown` `preventDefault` keeps it from taking focus or
 * collapsing the selection. Only the chosen destination takes focus.
 */
export function QuoteSelectionPopover(props: QuoteSelectionPopoverProps) {
  const {
    snapshot,
    onQuote,
    onAnswer,
    onDismiss,
    onQuoted,
    boundaryRef,
    bottomOverlayInsetPx,
  } = props;
  const floatingRef = useRef<HTMLDivElement | null>(null);
  const paneFocused = usePaneFocused();

  // Once the native menu has closed there may be no live selection left
  // to collapse. A tap outside the two choices still dismisses them.
  useEffect(() => {
    if (!snapshot.fromNativeMenu) return;
    const onPress = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !floatingRef.current?.contains(event.target)
      )
        onDismiss();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onDismiss();
    };
    document.addEventListener("pointerdown", onPress, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPress, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [snapshot.fromNativeMenu, onDismiss]);

  useLayoutEffect(() => {
    if (!paneFocused) return;
    const floating = floatingRef.current;
    if (floating === null) return;
    const { range } = snapshot;

    // The rect Floating UI reads; recomputed each reposition to the first
    // visible selected line so the button rides the visible portion.
    let currentAnchor = range.getBoundingClientRect();
    const virtualReference = {
      // `contextElement` lets autoUpdate treat the transcript scroller (an
      // overflow ancestor of the root) as a scroll source, so scrolling the
      // transcript - not only the window - repositions the popover.
      contextElement: snapshot.root,
      getBoundingClientRect: () => currentAnchor,
    };

    const reposition = (): void => {
      // Anchor guard: the transcript is memoized + virtualized + streaming, so
      // the range's nodes can be replaced or unmounted while the popover is
      // open. Dismiss instead of repositioning to a garbage/corner position.
      // Liveness guard: while the setting was off no `selectionchange` listener
      // ran, so a snapshot can outlive its selection (off -> collapse -> on).
      if (
        !isRangeAnchored(range) ||
        (!snapshot.fromNativeMenu && !isSelectionLiveInRoot(snapshot.root))
      ) {
        onDismiss();
        return;
      }
      const container = boundaryRef.current;
      // Clamped, not the raw element: the composer/queue dock overlays the
      // bottom of this region without shrinking its box - the raw rect's
      // bottom edge extends behind the opaque dock.
      const clampedContainerRect =
        container === null
          ? null
          : chatBottomOverlayClampedRect(container, bottomOverlayInsetPx);
      const anchor =
        clampedContainerRect === null
          ? firstLineRect(range)
          : firstVisibleLineRect(range, clampedContainerRect);
      if (anchor === null) {
        // Selection fully scrolled out of the transcript viewport: hide the
        // button but KEEP the snapshot so it returns when a line scrolls back.
        floating.style.visibility = "hidden";
        return;
      }
      currentAnchor = anchor;
      floating.style.visibility = "visible";
      const boundary =
        clampedContainerRect === null
          ? undefined
          : {
              x: clampedContainerRect.x,
              y: clampedContainerRect.y,
              width: clampedContainerRect.width,
              height: clampedContainerRect.height,
            };
      if (boundary)
        floating.style.maxWidth = `${Math.max(0, boundary.width - 16)}px`;
      void computePosition(virtualReference, floating, {
        placement: "top-start",
        middleware: [
          offset(6),
          flip({ boundary, padding: 8 }),
          // Clamp within the transcript viewport on BOTH axes so the button
          // never renders over app chrome when the start scrolls above.
          shift({ boundary, crossAxis: true, padding: 8 }),
        ],
      }).then(({ x, y }) => {
        if (!floating.isConnected) return;
        floating.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
      });
    };
    reposition();
    return autoUpdate(virtualReference, floating, reposition);
  }, [snapshot, onDismiss, boundaryRef, paneFocused, bottomOverlayInsetPx]);

  if (!paneFocused || typeof document === "undefined") return null;

  return createPortal(
    <div
      ref={floatingRef}
      data-slot="quote-selection-popover"
      // No entrance animation: `animate-in` runs the `enter` keyframe, whose
      // only `from` frame drives `transform` to the element's underlying value.
      // Since positioning here IS a `transform` (Floating UI, set below), the
      // keyframe animated the button diagonally from the `top-0 left-0` corner
      // to the anchor. The app's other floating popovers (FloatingDraftPopover,
      // MentionPreviewPanel) position with transform and add no entrance
      // animation for the same reason; match them.
      className="absolute top-0 left-0 z-50 flex max-w-safe-dvw items-center rounded-md border border-border bg-popover p-0.5 text-popover-foreground shadow-lg"
    >
      {onAnswer ? (
        <button
          type="button"
          className={ACTION_CLASS}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            onAnswer(snapshot);
            onDismiss();
          }}
        >
          <PencilLine className="size-3.5 shrink-0" aria-hidden />
          Quote in answer
        </button>
      ) : null}
      {onAnswer && onQuote ? (
        <span className="h-4 w-px shrink-0 bg-border" aria-hidden />
      ) : null}
      {onQuote ? (
        <button
          type="button"
          className={ACTION_CLASS}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (!onQuote(snapshot)) return;
            onQuoted();
            onDismiss();
          }}
        >
          {props.chatIcon ?? (
            <TextQuote className="size-3.5 shrink-0" aria-hidden />
          )}
          <span className="line-clamp-2 max-w-48 text-left wrap-anywhere">
            {props.chatLabel ?? "Quote"}
          </span>
        </button>
      ) : null}
    </div>,
    document.body,
  );
}

const ACTION_CLASS = cn(
  "inline-flex min-w-0 items-center gap-1.5 rounded-sm px-2 py-1 pointer-coarse:min-h-11",
  "text-xs font-medium text-popover-foreground transition-colors",
  "hover:bg-foreground/8 focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none",
);

function isRangeAnchored(range: Range): boolean {
  if (!range.startContainer.isConnected || !range.endContainer.isConnected) {
    return false;
  }
  const rect = range.getBoundingClientRect();
  return rect.width > 0 || rect.height > 0;
}

// The live selection must still be non-collapsed and start inside the quotable
// root the snapshot came from. Comparing the start (not the end) tolerates the
// triple-click clamp, whose end intentionally sits past the root.
function isSelectionLiveInRoot(root: Element): boolean {
  const selection = window.getSelection();
  if (
    selection === null ||
    selection.isCollapsed ||
    selection.rangeCount === 0
  ) {
    return false;
  }
  return root.contains(selection.getRangeAt(0).startContainer);
}
