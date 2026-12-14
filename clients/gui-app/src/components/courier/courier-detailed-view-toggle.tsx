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

/** The eye's gap from the top of the conversation, or from the find bar. */
const FLOATING_EYE_GAP_PX = 6;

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
 * below the tile's find bar while that is open; the minimap's rail is centred
 * on the same edge. `hidden` while a subagent's conversation is open in the
 * chat's place: it is not a chat of its own. In a bot nothing has been
 * written in, the pick is also the view the bots made after it start in.
 */
export function CourierFloatingEye(props: {
  readonly hidden: boolean;
}): ReactNode {
  const scope = use(CourierViewEyeScopeContext);
  const chatId = scope?.chatId ?? "";
  const loaded = scope?.loaded ?? false;
  const hasMessages = scope?.hasMessages ?? false;
  const shown = useCourierViewEyeShown(chatId, loaded, hasMessages);
  const detailed = useCourierDetailedView(chatId);
  const unwrittenBot = useIsUnwrittenBot(chatId, loaded, hasMessages);
  const findOpen = useTileFindBarOpen();
  const coarse = useCoarsePointer();
  const inMargin = PHONE_EYE_IN_TEXT_MARGIN && coarse;
  const [top, setTop] = useState(FLOATING_EYE_GAP_PX);
  const place = useCallback(
    (holder: HTMLDivElement | null) => {
      if (holder === null) return;
      const pane = holder.parentElement;
      if (pane === null) return;
      const reposition = (): void => {
        setTop(floatingEyeTop(pane));
      };
      reposition();
      const observer = new ResizeObserver(reposition);
      observer.observe(pane);
      const transcript = pane.querySelector("[data-chat-transcript]");
      if (transcript !== null) observer.observe(transcript);
      // The find bar is a new element each time it opens: observe that one.
      const bar = findOpen ? findBarOf(pane) : null;
      if (bar !== null) observer.observe(bar);
      return () => {
        observer.disconnect();
      };
    },
    [findOpen],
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
        inMargin ? "right-0" : "right-1 shadow-sm",
      )}
      style={{ top }}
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

/**
 * The eye's top in `pane`: a gap below the top of the conversation (a line
 * drawn in flow above it, a destroyed sandbox's, pushes it down) and below the
 * tile's open find bar, which floats over the same corner.
 */
function floatingEyeTop(pane: HTMLElement): number {
  const paneTop = pane.getBoundingClientRect().top;
  const transcript = pane.querySelector("[data-chat-transcript]");
  const conversationTop =
    transcript === null ? 0 : transcript.getBoundingClientRect().top - paneTop;
  const bar = findBarOf(pane);
  const barBottom =
    bar === null ? 0 : bar.getBoundingClientRect().bottom - paneTop;
  return Math.max(conversationTop, barBottom, 0) + FLOATING_EYE_GAP_PX;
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
