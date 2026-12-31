import {
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Eye, EyeClosed } from "lucide-react";
import { CourierViewEyeScopeContext } from "@/components/courier/courier-view-eye-scope";
import { ViewEyeRoomContext } from "@/components/courier/view-eye-room";
import { TileFindContext } from "@/components/epic-canvas/tile-find/tile-find-adapter-context";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { usePaneActivationFocusIntent } from "@/components/epic-canvas/pane-activation";
import {
  courierViewSwitchLabel,
  useCourierViewSwitch,
  useIsUnwrittenBot,
} from "@/components/courier/use-courier-chat";
import { useMotionEnabled } from "@/lib/animation/use-motion-enabled";
import { useArrangementValue, useRegionValues } from "@/lib/layout-overrides";
import { cn } from "@/lib/utils";
import {
  setCourierDetailedView,
  setDefaultDetailedView,
  setUnwrittenBotDetailedView,
  useCourierDetailedView,
  useDefaultDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import { useTileFindStore } from "@/stores/tile-find";

/**
 * How long after a press the eye keeps the focus it had: the card that takes
 * the composer's place in Detailed view would take it on its next frame.
 */
const VIEW_EYE_FOCUS_HOLD_MS = 2000;

/** How long a tap on a touch screen shows the words of the view it opened. */
const VIEW_EYE_TAP_WORDS_MS = 2000;

/**
 * The eye's gap from the top of the conversation, the find bar, the minimap's
 * rail and the dock.
 */
const FLOATING_EYE_GAP_PX = 6;

/** The eye's distance from the pane's right edge. */
const FLOATING_EYE_EDGE_PX = 4;

/**
 * The eye's lower edge from the top of the conversation, set on the pane: the
 * actions of a tall message hold just below it (`courier-side-capsule.ts`).
 */
const EYE_BOTTOM = "--courier-eye-bottom";

/** The chat whose view the eye floating over its conversation switches. */
export function CourierViewEyeScope(props: {
  readonly chatId: string;
  readonly loaded: boolean;
  readonly hasMessages: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const { chatId, loaded, hasMessages } = props;
  const scope = useMemo(
    () => ({ chatId, loaded, hasMessages }),
    [chatId, loaded, hasMessages],
  );
  return (
    <CourierViewEyeScopeContext value={scope}>
      {props.children}
    </CourierViewEyeScopeContext>
  );
}

/**
 * The eye floating at the top right of the chat's conversation, where the
 * chat shows the switch (`useCourierViewSwitch`): it takes no row and no
 * column, and stays the same button across a switch. It sits in the pane the
 * conversation fills, below anything drawn in flow above the conversation and
 * below the tile's find bar while that is open, and left of the minimap's
 * rail where the two would meet (a short pane with the find bar open). Where
 * it does not fit above the dock (a short pane with a list open in the dock)
 * it is not drawn. `hidden` while a subagent's conversation is open in the
 * chat's place: it is not a chat of its own. In a bot nothing has been
 * written in, the pick is also this device's default view.
 */
export function CourierFloatingEye(props: {
  readonly hidden: boolean;
  /**
   * The chat's lower surfaces as the tile measures them, the live dock or a
   * restored thread's; `null` while it has none.
   */
  readonly dock: HTMLElement | null;
}): ReactNode {
  const { dock } = props;
  const scope = use(CourierViewEyeScopeContext);
  const chatId = scope?.chatId ?? "";
  const loaded = scope?.loaded ?? false;
  const hasMessages = scope?.hasMessages ?? false;
  const viewSwitch = useCourierViewSwitch(chatId);
  const detailed = useCourierDetailedView(chatId);
  const unwrittenBot = useIsUnwrittenBot(chatId, loaded, hasMessages);
  // An empty thread keeps the way out of Detailed view.
  const shown =
    viewSwitch !== "hidden" &&
    loaded &&
    (hasMessages || detailed || unwrittenBot);
  const findOpen = useTileFindBarOpen();
  // A move of the minimap to the other side moves its rail with no resize.
  const minimapSide = useArrangementValue("minimapSide");
  const beside = useRegionValues("messageButtons").position === "beside";
  const [spot, setSpot] = useState<FloatingEyeSpot>({
    top: FLOATING_EYE_GAP_PX,
    right: FLOATING_EYE_EDGE_PX,
    fits: true,
    bottomInConversation: 0,
  });
  const place = useCallback(
    (holder: HTMLDivElement | null) => {
      if (holder === null) return;
      const pane = holder.parentElement;
      if (pane === null) return;
      const reposition = (): void => {
        const next = floatingEyeSpot({
          pane,
          eye: holder,
          dock,
          railOnRight: minimapSide === "right",
        });
        setSpot(next);
        if (beside)
          pane.style.setProperty(EYE_BOTTOM, `${next.bottomInConversation}px`);
      };
      reposition();
      let frame = 0;
      const repositionNextFrame = (): void => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(reposition);
      };
      // What changed this placement (a side, the dock) may be laid out a
      // frame later.
      repositionNextFrame();
      const observer = new ResizeObserver(reposition);
      observer.observe(pane);
      if (dock !== null) observer.observe(dock);
      // The find bar is a new element each time it opens: observe that one.
      const bar = findOpen ? findBarOf(pane) : null;
      if (bar !== null) observer.observe(bar);
      // A switch of view draws the conversation anew, after the eye: follow
      // the conversation, whose top a line above it moves, and the minimap
      // and its rail as they come and go. The minimap is drawn once the
      // conversation has rows; its rail is centred in its box, which the
      // dock's height sets, and grows with the conversation.
      let followed: readonly Element[] = [];
      const followRedrawn = (): void => {
        const next = REDRAWN_SELECTORS.flatMap((selector) => {
          const element = pane.querySelector(selector);
          return element === null ? [] : [element];
        });
        if (
          next.length === followed.length &&
          next.every((element, index) => element === followed[index])
        ) {
          return;
        }
        for (const element of followed) observer.unobserve(element);
        for (const element of next) observer.observe(element);
        followed = next;
        repositionNextFrame();
      };
      followRedrawn();
      const drawn = new MutationObserver((records) => {
        if (records.some(touchesRedrawn)) followRedrawn();
      });
      drawn.observe(pane, { childList: true, subtree: true });
      return () => {
        cancelAnimationFrame(frame);
        observer.disconnect();
        drawn.disconnect();
        if (beside) pane.style.removeProperty(EYE_BOTTOM);
      };
    },
    [findOpen, dock, minimapSide, beside],
  );
  if (scope === null || props.hidden || !shown) return null;
  return (
    <div
      ref={place}
      data-testid="courier-floating-eye"
      // An opaque plate under the outline's see-through fill: text scrolling
      // under the eye does not show through it.
      className={cn(
        "pointer-events-auto absolute z-30 flex rounded-full bg-canvas text-ui-sm shadow-sm",
        !spot.fits && "invisible",
      )}
      style={{ top: spot.top, right: spot.right }}
    >
      <ViewEye
        detailed={detailed}
        disabled={viewSwitch === "disabled"}
        onSwitch={(next) => {
          if (unwrittenBot) setUnwrittenBotDetailedView(chatId, next);
          else setCourierDetailedView(chatId, next);
        }}
      />
    </div>
  );
}

/** Whether the find bar of the tile around this place is open. */
function useTileFindBarOpen(): boolean {
  const tileFind = use(TileFindContext);
  const tileInstanceId = tileFind?.tileInstanceId ?? null;
  return useTileFindStore((state) =>
    tileInstanceId === null
      ? false
      : state.uiByTileInstanceId[tileInstanceId]?.isOpen === true,
  );
}

/** The open find bar of the tile holding `pane`, if any. */
function findBarOf(pane: HTMLElement): Element | null {
  return (
    pane
      .closest("[data-tile-find-scope]")
      ?.querySelector(':scope > [data-testid="tile-find-bar"]') ?? null
  );
}

/** The minimap, whose rail of controls is drawn only for a pointer that hovers. */
const MINIMAP_SELECTOR = '[data-testid="chat-turn-minimap"]';
const RAIL_SELECTOR = `${MINIMAP_SELECTOR} [aria-label="Message minimap controls"]`;

/**
 * What a switch of view draws anew and the eye follows: the conversation, the
 * minimap, and the minimap's rail, which can be drawn on its own.
 */
const TRANSCRIPT_SELECTOR = "[data-chat-transcript]";
const REDRAWN_SELECTORS = [
  TRANSCRIPT_SELECTOR,
  MINIMAP_SELECTOR,
  RAIL_SELECTOR,
] as const;
const ANY_REDRAWN = `${TRANSCRIPT_SELECTOR}, ${MINIMAP_SELECTOR}, [aria-label="Message minimap controls"]`;

/** Whether a change to the pane's tree added or removed one of them. */
function touchesRedrawn(record: MutationRecord): boolean {
  for (const nodes of [record.addedNodes, record.removedNodes]) {
    for (const node of nodes) {
      if (
        node instanceof Element &&
        (node.matches(ANY_REDRAWN) || node.querySelector(ANY_REDRAWN) !== null)
      ) {
        return true;
      }
    }
  }
  return false;
}

interface FloatingEyeSpot {
  /** Its top and right offsets in the pane, px. */
  readonly top: number;
  readonly right: number;
  /** Whether it fits above the dock; it is not drawn where it does not. */
  readonly fits: boolean;
  /** Its lower edge from the top of the conversation, px. */
  readonly bottomInConversation: number;
}

/**
 * Where the eye goes in `pane`, `FLOATING_EYE_EDGE_PX` from its right edge
 * at rest. Its top is a gap below the top of the conversation (a line drawn
 * in flow above it, a destroyed sandbox's, pushes it down) and below the
 * tile's open find bar, which floats over the same corner. Where the minimap's rail, centred
 * on the same edge, reaches that height (a short pane with the find bar
 * open), it moves left of the rail. It fits only with a gap above the dock.
 * The eye's resting height is its width too: open to its words, it grows
 * left, away from the rail.
 */
function floatingEyeSpot(input: {
  readonly pane: HTMLElement;
  readonly eye: HTMLElement;
  readonly dock: HTMLElement | null;
  /** Whether the minimap's rail is on the eye's side. */
  readonly railOnRight: boolean;
}): FloatingEyeSpot {
  const { pane, eye, dock, railOnRight } = input;
  const paneBox = pane.getBoundingClientRect();
  const size = eye.getBoundingClientRect().height;
  const transcript = pane.querySelector(TRANSCRIPT_SELECTOR);
  const conversationTop =
    transcript === null
      ? 0
      : transcript.getBoundingClientRect().top - paneBox.top;
  const bar = findBarOf(pane);
  const barBottom =
    bar === null ? 0 : bar.getBoundingClientRect().bottom - paneBox.top;
  const top = Math.max(conversationTop, barBottom, 0) + FLOATING_EYE_GAP_PX;
  const eyeTop = paneBox.top + top;
  const eyeBottom = eyeTop + size;
  let right = FLOATING_EYE_EDGE_PX;
  const rail = railOnRight
    ? pane.querySelector(RAIL_SELECTOR)?.getBoundingClientRect()
    : undefined;
  if (rail !== undefined && rail.width > 0) {
    const eyeRight = paneBox.right - FLOATING_EYE_EDGE_PX;
    const meets =
      eyeTop < rail.bottom + FLOATING_EYE_GAP_PX &&
      eyeBottom + FLOATING_EYE_GAP_PX > rail.top &&
      eyeRight - size < rail.right &&
      eyeRight > rail.left;
    if (meets) right = paneBox.right - rail.left + FLOATING_EYE_GAP_PX;
  }
  const fits =
    dock === null ||
    eyeBottom + FLOATING_EYE_GAP_PX <= dock.getBoundingClientRect().top;
  return {
    top,
    right,
    fits,
    bottomInConversation: top + size - conversationTop,
  };
}

/**
 * The same eye in the New task composer's footer row, before any bot exists:
 * it picks this device's default view, which the task's first bot opens in, as
 * does every bot chat and thread the person has not switched. Settings shows
 * the same default.
 */
export function DefaultViewToggle(): ReactNode {
  const detailed = useDefaultDetailedView();
  return (
    <ViewEye
      detailed={detailed}
      disabled={false}
      onSwitch={setDefaultDetailedView}
    />
  );
}

/**
 * The switch between a chat's conversation (the focused view) and Detailed
 * view. At rest an eye only: shut and plain in the focused view, open and
 * pressed in Detailed view. Where it has room (outside a `ViewEyeSlot`, or in
 * one wide enough) it opens to the left to the words naming the view the
 * person is in while the pointer is over it or it has keyboard focus, and for
 * two seconds after a tap on a touch screen, which has neither; where it has
 * not, the same words are its tooltip. Its name says what a press does. It is
 * one button in both views, so the focus stays on it across a switch.
 */
function ViewEye(props: {
  readonly disabled: boolean;
  readonly detailed: boolean;
  readonly onSwitch: (detailed: boolean) => void;
}): ReactNode {
  const { detailed, disabled, onSwitch } = props;
  const motion = useMotionEnabled();
  const focusIntent = usePaneActivationFocusIntent();
  const roomy = use(ViewEyeRoomContext) && !disabled;
  // The tooltip's own open and close, held shut while the words have room.
  const [tooltipOpen, setTooltipOpen] = useState(false);
  // Counts taps on a touch screen; each one restarts the words' two seconds.
  const [taps, setTaps] = useState(0);
  const tapWords = taps > 0;
  useEffect(() => {
    if (taps === 0) return;
    const timer = window.setTimeout(() => {
      setTaps(0);
    }, VIEW_EYE_TAP_WORDS_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [taps]);
  const label = courierViewSwitchLabel({ disabled, detailed });
  const wordsText = detailed ? "Detailed view" : "Focused view";
  // The focus stays on the eye across a switch, and the card that takes the
  // composer's place does not take it on its next frame: the pane is told
  // the person's focus is on a control.
  const button = useRef<HTMLButtonElement>(null);
  const focusUntil = useRef(0);
  // What pressed the eye: a finger or a pen shows its words on the switch,
  // on a touch laptop whose main pointer is a mouse too.
  const pressedBy = useRef("");
  useLayoutEffect(() => {
    const until = focusUntil.current;
    if (until === 0) return;
    focusUntil.current = 0;
    if (until <= Date.now()) return;
    const node = button.current;
    if (node === null) return;
    node.focus({ preventScroll: true });
    focusIntent.mark(node, node.closest('[data-testid="chat-tile"]') ?? node);
  }, [detailed, focusIntent]);
  return (
    // Finger-sized on touch: a 24px button has no slop of its own.
    <span data-mobile-shell-touch-scope="" className="contents">
      <TooltipWrapper
        label={disabled ? label : wordsText}
        open={!roomy && (tooltipOpen || tapWords)}
        onOpenChange={setTooltipOpen}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <Button
          ref={button}
          type="button"
          variant="outline"
          size="icon-pill"
          aria-label={label}
          aria-disabled={disabled}
          className="aria-disabled:opacity-50"
          aria-pressed={detailed}
          data-before-access=""
          data-testid="courier-detailed-view-toggle"
          onPointerDown={(event) => {
            pressedBy.current = event.pointerType;
          }}
          onClick={(event) => {
            // A key press has no pointer down of its own: it shows no words.
            const tapped =
              event.detail > 0 &&
              (pressedBy.current === "touch" || pressedBy.current === "pen");
            pressedBy.current = "";
            if (tapped) setTaps((n) => n + 1);
            if (disabled) return;
            const from = event.currentTarget;
            focusUntil.current =
              from.ownerDocument.activeElement === from
                ? Date.now() + VIEW_EYE_FOCUS_HOLD_MS
                : 0;
            onSwitch(!detailed);
          }}
        >
          {detailed ? (
            <Eye className="size-3.5" aria-hidden />
          ) : (
            <EyeClosed className="size-3.5" aria-hidden />
          )}
          {roomy ? (
            <span
              aria-hidden
              data-testid="courier-detailed-view-words"
              className={cn(
                "grid grid-cols-[0fr] overflow-hidden whitespace-nowrap group-hover/button:grid-cols-[1fr] group-focus-visible/button:grid-cols-[1fr]",
                tapWords && "grid-cols-[1fr]",
                motion &&
                  "transition-[grid-template-columns] duration-150 ease-out",
              )}
            >
              <span className="min-w-0">
                <span className="ps-1">{wordsText}</span>
              </span>
            </span>
          ) : null}
        </Button>
      </TooltipWrapper>
    </span>
  );
}
