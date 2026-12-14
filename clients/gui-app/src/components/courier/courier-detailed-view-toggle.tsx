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
import { Eye } from "lucide-react";
import { CourierViewEyeScopeContext } from "@/components/courier/courier-view-eye-scope";
import { ViewEyeRoomContext } from "@/components/courier/view-eye-room";
import { TileFindContext } from "@/components/epic-canvas/tile-find/tile-find-adapter-context";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { usePaneActivationFocusIntent } from "@/components/epic-canvas/pane-activation";
import {
  useCourierViewEyeShown,
  useIsUnwrittenBot,
} from "@/components/courier/use-courier-chat";
import {
  isCoarsePointer,
  useCoarsePointer,
} from "@/hooks/ui/use-coarse-pointer";
import { useMotionEnabled } from "@/lib/animation/use-motion-enabled";
import { useArrangementValue } from "@/lib/layout-overrides";
import { cn } from "@/lib/utils";
import {
  setCourierDetailedView,
  setNewBotsDetailedView,
  setUnwrittenBotDetailedView,
  useCourierDetailedView,
  useNewBotsDetailedView,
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
 * Whether the floating eye on a touch screen is the 16px one that fits the
 * phone's text margin, rather than the 24px one that reaches past it over the
 * end of a full-width line. Both are kept until one is chosen.
 */
const PHONE_EYE_IN_TEXT_MARGIN: boolean = false;

/**
 * The eye's gap from the top of the conversation, the find bar, the minimap's
 * rail and the dock.
 */
const FLOATING_EYE_GAP_PX = 6;

/** The 24px eye's distance from the pane's right edge. */
const FLOATING_EYE_EDGE_PX = 4;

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
 * chat offers the switch (`useCourierViewEyeShown`): it takes no row and no
 * column, and stays the same button across a switch. It sits in the pane the
 * conversation fills, below anything drawn in flow above the conversation and
 * below the tile's find bar while that is open, and left of the minimap's
 * rail where the two would meet (a short pane with the find bar open). Where
 * it does not fit above the dock (a short pane with a list open in the dock)
 * it is not drawn. `hidden` while a subagent's conversation is open in the
 * chat's place: it is not a chat of its own. In a bot nothing has been
 * written in, the pick is also the view the bots made after it start in.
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
  const shown = useCourierViewEyeShown(chatId, loaded, hasMessages);
  const detailed = useCourierDetailedView(chatId);
  const unwrittenBot = useIsUnwrittenBot(chatId, loaded, hasMessages);
  const findOpen = useTileFindBarOpen();
  // A move of the minimap to the other side moves its rail with no resize.
  const minimapSide = useArrangementValue("minimapSide");
  const coarse = useCoarsePointer();
  const inMargin = PHONE_EYE_IN_TEXT_MARGIN && coarse;
  const edge = inMargin ? 0 : FLOATING_EYE_EDGE_PX;
  const [spot, setSpot] = useState<FloatingEyeSpot>({
    top: FLOATING_EYE_GAP_PX,
    right: edge,
    fits: true,
  });
  const place = useCallback(
    (holder: HTMLDivElement | null) => {
      if (holder === null) return;
      const pane = holder.parentElement;
      if (pane === null) return;
      const reposition = (): void => {
        setSpot(
          floatingEyeSpot({
            pane,
            eye: holder,
            edge,
            dock,
            railOnRight: minimapSide === "right",
          }),
        );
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
      const transcript = pane.querySelector("[data-chat-transcript]");
      if (transcript !== null) observer.observe(transcript);
      // The find bar is a new element each time it opens: observe that one.
      const bar = findOpen ? findBarOf(pane) : null;
      if (bar !== null) observer.observe(bar);
      // The minimap is drawn once the conversation has rows, and drawn anew
      // with it on a switch of view, after the eye: follow it and its rail as
      // they come and go. The rail is centred in the minimap's box, which the
      // dock's height sets, and grows with the conversation.
      let followed: readonly Element[] = [];
      const followMinimap = (): void => {
        const next = [MINIMAP_SELECTOR, RAIL_SELECTOR].flatMap((selector) => {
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
      followMinimap();
      const drawn = new MutationObserver((records) => {
        if (records.some(touchesMinimap)) followMinimap();
      });
      drawn.observe(pane, { childList: true, subtree: true });
      return () => {
        cancelAnimationFrame(frame);
        observer.disconnect();
        drawn.disconnect();
      };
    },
    [findOpen, edge, dock, minimapSide],
  );
  if (scope === null || props.hidden || !shown) return null;
  return (
    <div
      ref={place}
      data-testid="courier-floating-eye"
      // An opaque plate under the outline's see-through fill: text scrolling
      // under the eye does not show through it.
      className={cn(
        "pointer-events-auto absolute z-30 flex rounded-full bg-canvas text-ui-sm",
        !inMargin && "shadow-sm",
        !spot.fits && "invisible",
      )}
      style={{ top: spot.top, right: spot.right }}
    >
      <ViewEye
        detailed={detailed}
        small={inMargin}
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

/** The minimap or its rail, either of which can be drawn on its own. */
const MINIMAP_OR_RAIL = `${MINIMAP_SELECTOR}, [aria-label="Message minimap controls"]`;

/** Whether a change to the pane's tree added or removed the minimap or rail. */
function touchesMinimap(record: MutationRecord): boolean {
  for (const nodes of [record.addedNodes, record.removedNodes]) {
    for (const node of nodes) {
      if (
        node instanceof Element &&
        (node.matches(MINIMAP_OR_RAIL) ||
          node.querySelector(MINIMAP_OR_RAIL) !== null)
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
}

/**
 * Where the eye goes in `pane`, `edge` px from its right edge at rest. Its
 * top is a gap below the top of the conversation (a line drawn in flow above
 * it, a destroyed sandbox's, pushes it down) and below the tile's open find
 * bar, which floats over the same corner. Where the minimap's rail, centred
 * on the same edge, reaches that height (a short pane with the find bar
 * open), it moves left of the rail. It fits only with a gap above the dock.
 * The eye's resting height is its width too: open to its words, it grows
 * left, away from the rail.
 */
function floatingEyeSpot(input: {
  readonly pane: HTMLElement;
  readonly eye: HTMLElement;
  readonly edge: number;
  readonly dock: HTMLElement | null;
  /** Whether the minimap's rail is on the eye's side. */
  readonly railOnRight: boolean;
}): FloatingEyeSpot {
  const { pane, eye, edge, dock, railOnRight } = input;
  const paneBox = pane.getBoundingClientRect();
  const size = eye.getBoundingClientRect().height;
  const transcript = pane.querySelector("[data-chat-transcript]");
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
  let right = edge;
  const rail = railOnRight
    ? pane.querySelector(RAIL_SELECTOR)?.getBoundingClientRect()
    : undefined;
  if (rail !== undefined && rail.width > 0) {
    const eyeRight = paneBox.right - edge;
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
  return { top, right, fits };
}

/**
 * The same eye in the New task composer's footer row, before any bot exists:
 * it picks the view the task's first bot, and every bot made after it, starts
 * in on this device. A chat that already exists keeps its own view.
 */
export function NewBotsDetailedViewToggle(): ReactNode {
  const detailed = useNewBotsDetailedView();
  return (
    <ViewEye
      detailed={detailed}
      small={false}
      onSwitch={setNewBotsDetailedView}
    />
  );
}

/**
 * The switch between a chat's conversation (the focused view) and Detailed
 * view. At rest an eye only: plain in the focused view, pressed in Detailed
 * view. Where it has room (outside a `ViewEyeSlot`, or in one wide enough) it
 * opens to the left to the words naming the view the person is in while the
 * pointer is over it or it has keyboard focus, and for two seconds after a
 * tap on a touch screen, which has neither; where it has not, the same words
 * are its tooltip. Its name says what a press does. It is one button in both
 * views, so the focus stays on it across a switch.
 */
function ViewEye(props: {
  readonly detailed: boolean;
  /** The 16px eye with no border (`PHONE_EYE_IN_TEXT_MARGIN`). */
  readonly small: boolean;
  readonly onSwitch: (detailed: boolean) => void;
}): ReactNode {
  const { detailed, onSwitch } = props;
  const motion = useMotionEnabled();
  const focusIntent = usePaneActivationFocusIntent();
  const roomy = use(ViewEyeRoomContext);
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
  const wordsText = detailed ? "Detailed view" : "Focused view";
  // The focus stays on the eye across a switch, and the card that takes the
  // composer's place does not take it on its next frame: the pane is told
  // the person's focus is on a control.
  const button = useRef<HTMLButtonElement>(null);
  const focusUntil = useRef(0);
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
        label={wordsText}
        open={!roomy && (tooltipOpen || tapWords)}
        onOpenChange={setTooltipOpen}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <Button
          ref={button}
          type="button"
          variant={props.small ? "ghost" : "outline"}
          size={props.small ? "icon-pill-xs" : "icon-pill"}
          aria-label={detailed ? "Leave detailed view" : "Detailed view"}
          aria-pressed={detailed}
          data-testid="courier-detailed-view-toggle"
          onClick={(event) => {
            const from = event.currentTarget;
            focusUntil.current =
              from.ownerDocument.activeElement === from
                ? Date.now() + VIEW_EYE_FOCUS_HOLD_MS
                : 0;
            if (isCoarsePointer()) setTaps((n) => n + 1);
            onSwitch(!detailed);
          }}
        >
          <Eye className={props.small ? "size-3" : "size-3.5"} aria-hidden />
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
