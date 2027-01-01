import { TranscriptEndInsetContext } from "@/components/chat/transcript-end-inset-context";
import {
  use,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { drawInTurn } from "@/components/courier/draw-in-turn";
import { COURIER_CHAT_TILE_SELECTOR } from "@/components/courier/courier-message-details";
import { CourierBubbleTouchLine } from "@/components/courier/courier-touch-actions";
import {
  CourierActionLineContext,
  type CourierActionLine,
} from "@/components/courier/use-courier-touch-line";
import { watchEdgeCapsule } from "@/components/courier/courier-edge-capsule";
import {
  watchSideCapsule,
  SIDE_RAIL,
  SIDE_STICKY,
} from "@/components/courier/courier-side-capsule";
import { cn } from "@/lib/utils";

/**
 * Off a touch screen: shown while the pointer is anywhere on the bubble's row
 * of the list ({@link POINTED}), the bubble and the capsule
 * included, unless something else lies over them or a
 * menu opened from another bubble's actions is open in the pane
 * ({@link MENU_OPEN}); while a
 * key's focus is on the bubble or on one of its actions; and while a menu
 * opened from one of them is open. A click leaves nothing that shows them:
 * the bubble takes focus from a click, and only a key's focus
 * (`:focus-visible`) counts; a card the pointer opened hands no focus back as
 * it closes. They fade in over 140ms and out over 100ms, and stop taking the
 * pointer at once. Only the keys take the pointer, never the capsule's shell
 * or the gaps between them.
 */
const SHOWN_WHILE_POINTED = cn(
  "pointer-events-none opacity-0 transition-opacity duration-100 ease-in motion-reduce:transition-none",
  "not-in-[[data-courier-menu-open]]:data-courier-pointed:[&_button]:pointer-events-auto not-in-[[data-courier-menu-open]]:data-courier-pointed:opacity-100 not-in-[[data-courier-menu-open]]:data-courier-pointed:duration-140 not-in-[[data-courier-menu-open]]:data-courier-pointed:ease-[cubic-bezier(0.2,0.75,0.25,1)]",
  "group-has-[[data-courier-bubble-box]:focus-visible]/courier-bubble:[&_button]:pointer-events-auto group-has-[[data-courier-bubble-box]:focus-visible]/courier-bubble:opacity-100 group-has-[[data-courier-bubble-box]:focus-visible]/courier-bubble:duration-140 group-has-[[data-courier-bubble-box]:focus-visible]/courier-bubble:ease-[cubic-bezier(0.2,0.75,0.25,1)]",
  "has-[:focus-visible]:[&_button]:pointer-events-auto has-[:focus-visible]:opacity-100 has-[:focus-visible]:duration-140 has-[:focus-visible]:ease-[cubic-bezier(0.2,0.75,0.25,1)]",
  "has-data-[state=open]:[&_button]:pointer-events-auto has-data-[state=open]:opacity-100 has-data-[state=open]:duration-140 has-data-[state=open]:ease-[cubic-bezier(0.2,0.75,0.25,1)]",
  "data-[yield]:opacity-0! data-[yield]:[&_button]:pointer-events-none!",
);

/**
 * The capsule: a pill of the chat's own ground (`--canvas`, a step lighter in
 * a dark theme) on a hairline and a soft shadow, a 4px shell around 24px keys
 * 2px apart (the widths `use-courier-action-room.ts` counts), 16px icons, the
 * keys quiet until pointed at, focused or holding an open menu. The hairline
 * is drawn inside its box (`inset`).
 */
const CAPSULE = cn(
  "sticky rounded-full p-1",
  "bg-canvas shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--foreground)_12%,transparent),0_2px_4px_rgb(0_0_0/0.05),0_6px_16px_rgb(0_0_0/0.09)] dark:bg-[color-mix(in_oklab,var(--foreground)_6%,var(--canvas))]",
  "text-[color-mix(in_oklab,var(--foreground)_81%,var(--canvas))] [&_svg]:size-4 [&_svg]:stroke-[1.8]",
  "[&_button]:rounded-full [&_button]:transition-colors [&_button]:duration-90 [&_button]:ease-out [&_button:is(:hover,:focus-visible,[data-state=open])]:bg-[color-mix(in_oklab,var(--foreground)_10%,var(--canvas))] [&_button:is(:hover,:focus-visible,[data-state=open])]:text-foreground",
  "[&_button:focus-visible]:border-transparent [&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-ring [&_button:focus-visible]:ring-inset",
);

/** The element a bubble and its actions are one group in. */
const BUBBLE_GROUP = "[data-courier-bubble-group]";

/** The bubble's own box, which takes its focus. */
const BUBBLE_BOX = "[data-courier-bubble-box]";

/**
 * The box around a row of a bot's conversation (`ChatTimelineRow`), which
 * shows its bubble's actions while the pointer is on it ({@link POINTED}): as
 * wide as the list and with no gap to the next row's, so the pointer is on
 * one row wherever it is level with it, beside the reading column too. A row
 * holds at most one bubble: a bot's turn is cut into a row per text block
 * (`assistantTurnPartCuts`).
 */
const ROW_BOX = "[data-courier-row-box]";

/**
 * Set while the pointer is on a bubble's row, on the three elements that look
 * different then and on no other: the capsule, the bubble's box (its outline,
 * courier-cards.tsx) and the list's item around the row, which stands over
 * the rows around it (`index.css`). Where no capsule is drawn, on the
 * bubble's box alone. A `:hover` rule that reaches them from
 * the row's box makes the browser style everything in the row again, which
 * for a long answer is most of a task switch.
 */
const POINTED = "data-courier-pointed";

/**
 * Set on the pane while a menu opened from a bubble's actions is open there:
 * that bubble's actions stay shown, and no other bubble's show from the
 * pointer until it closes.
 */
const MENU_OPEN = "data-courier-menu-open";

/** Less than the narrowest thing that can lie over the list, in px. */
const CLEAR_STEP_PX = 16;

/**
 * Whether a click anywhere on `line` lands in `list`, and not on something
 * that lies over it there: the round arrow or eye, the find bar, the message
 * box. Asked of the browser over the whole of the line's box.
 */
function lineIsClear(line: HTMLElement, list: HTMLElement): boolean {
  const box = line.getBoundingClientRect();
  const steps = Math.ceil(box.width / CLEAR_STEP_PX);
  return [box.top + 1, box.top + box.height / 2, box.bottom - 1].every((y) =>
    Array.from(
      { length: steps + 1 },
      (_, step) => box.left + 1 + ((box.width - 2) * step) / steps,
    ).every((x) => list.contains(document.elementFromPoint(x, y))),
  );
}

/** Whether the pointer is on one of these elements. */
function isPointedAt(from: ReadonlyArray<HTMLElement | null>): boolean {
  return from.some((element) => element?.matches(":hover") === true);
}

/**
 * Calls `enter` as the pointer comes onto these elements and `leave` as it
 * goes off them, not as it goes from one of them to another. Returns what
 * ends that.
 */
function followPointer(
  from: ReadonlyArray<HTMLElement | null>,
  enter: () => void,
  leave: () => void,
): () => void {
  const staysPointed = ({ relatedTarget }: MouseEvent): boolean =>
    relatedTarget instanceof Node &&
    from.some((element) => element?.contains(relatedTarget) === true);
  const entered = (event: MouseEvent): void => {
    if (!staysPointed(event)) enter();
  };
  const left = (event: MouseEvent): void => {
    if (!staysPointed(event)) leave();
  };
  const cameBack = (): void => {
    if (isPointedAt(from)) enter();
  };
  // Mouse events, as pointer events say the pointer left a row as soon as
  // something of it is dragged. A drag that ends off the row says nothing,
  // nor does the pointer coming straight back from there.
  const dropped = (): void => {
    if (isPointedAt(from)) return;
    leave();
    for (const element of from) {
      element?.addEventListener("mousemove", cameBack, { once: true });
    }
  };
  for (const element of from) {
    element?.addEventListener("mouseenter", entered);
    element?.addEventListener("mouseleave", left);
    element?.addEventListener("dragend", dropped);
  }
  return () => {
    for (const element of from) {
      element?.removeEventListener("mouseenter", entered);
      element?.removeEventListener("mouseleave", left);
      element?.removeEventListener("dragend", dropped);
      element?.removeEventListener("mousemove", cameBack);
    }
  };
}

/**
 * Marks the bubble's box while the pointer is on its row, for a bubble that
 * draws no capsule: a mouse in a narrow window brightens its outline too.
 */
function markTouchBubble(bubble: HTMLElement): (() => void) | undefined {
  const row = bubble.closest<HTMLElement>(ROW_BOX);
  const box = bubble.closest(BUBBLE_GROUP)?.querySelector(BUBBLE_BOX) ?? null;
  if (row === null || box === null) return;
  const mark = (pointed: boolean): void => {
    box.toggleAttribute(POINTED, pointed);
  };
  mark(isPointedAt([row]));
  const stop = followPointer(
    [row],
    () => {
      mark(true);
    },
    () => {
      mark(false);
    },
  );
  return () => {
    stop();
    mark(false);
  };
}

/** A menu opened from a bubble's actions, open now. */
const OPEN_MENU = "[data-courier-line] [data-state=open]";

/**
 * Calls `want` as soon as the actions of `bubble` can show: the pointer comes
 * onto its row, or is there already, or the bubble takes the focus. Returns
 * what ends that.
 */
function onWanted(bubble: HTMLElement, want: () => void): () => void {
  const group = bubble.closest<HTMLElement>(BUBBLE_GROUP) ?? bubble;
  const row = group.closest<HTMLElement>(ROW_BOX) ?? group;
  if (isPointedAt([row]) || bubble.contains(document.activeElement)) {
    want();
    return () => undefined;
  }
  const wanted = (): void => {
    flushSync(want);
  };
  row.addEventListener("mouseenter", wanted);
  group.addEventListener("focusin", wanted);
  return () => {
    row.removeEventListener("mouseenter", wanted);
    group.removeEventListener("focusin", wanted);
  };
}

/**
 * A bubble's actions in their capsule. They show nothing until the pointer or
 * the focus is on the message, and are most of what a message draws, so off a
 * touch screen they are drawn once it is, or when the page is idle
 * ({@link drawInTurn}), whichever comes first. They stay drawn from then on.
 */
export function CourierCapsule(props: {
  readonly align: "start" | "end";
  readonly placement: "side" | "top" | "bottom" | "touch";
  readonly dots: boolean;
  /** The bubble, which can be drawn around this. */
  readonly bubbleRef: RefObject<HTMLElement | null>;
  readonly children: ReactNode;
}): ReactNode {
  const { bubbleRef, placement } = props;
  const [bubble, setBubble] = useState<HTMLElement | null>(null);
  const drawn = bubble !== null;
  const touch = placement === "touch";
  // Not a layout effect: a ref on an element around this one is not set yet
  // when those run.
  useEffect(() => {
    const element = bubbleRef.current;
    if (drawn || element === null) return;
    const draw = (): void => {
      setBubble(element);
    };
    if (touch) {
      draw();
      return;
    }
    const stopWaiting = drawInTurn(draw);
    const stopWatching = onWanted(element, draw);
    return () => {
      stopWaiting();
      stopWatching();
    };
  }, [bubbleRef, drawn, touch]);
  if (bubble === null) return null;
  return (
    <DrawnCapsule
      align={props.align}
      placement={placement}
      dots={props.dots}
      bubble={bubble}
    >
      {props.children}
    </DrawnCapsule>
  );
}

/** Keep the same keys mounted across placement changes, including the focused one. */
function DrawnCapsule(props: {
  readonly align: "start" | "end";
  readonly placement: "side" | "top" | "bottom" | "touch";
  readonly dots: boolean;
  readonly bubble: HTMLElement;
  readonly children: ReactNode;
}): ReactNode {
  const { bubble, placement, align, dots } = props;
  // The scroller's --transcript-end-inset does not inherit into the rows.
  const bottom =
    placement === "bottom" ? use(TranscriptEndInsetContext) : undefined;
  const railRef = useRef<HTMLDivElement>(null);
  const lineRef = useRef<HTMLDivElement>(null);
  const holdsFocus = useRef(false);
  // The buttons and the dots give way to each other as the pane is resized: a
  // key's place among them goes on to the first of what is drawn now.
  useLayoutEffect(() => {
    if (!holdsFocus.current) return;
    lineRef.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [dots]);
  // The pane a key's label stays inside.
  const pane = useMemo(
    () => bubble.closest(COURIER_CHAT_TILE_SELECTOR),
    [bubble],
  );
  useLayoutEffect(() => {
    if (placement === "touch") return markTouchBubble(bubble);
    const rail = railRef.current;
    const line = lineRef.current;
    const column = bubble.closest<HTMLElement>(BUBBLE_GROUP);
    if (rail === null || line === null || column === null) return;
    const box = column.querySelector<HTMLElement>(BUBBLE_BOX);
    const rowBox = column.closest<HTMLElement>(ROW_BOX);
    const row = rowBox ?? (placement === "side" ? column : null);
    const from = row === null ? [box, line] : [row];
    const item = rowBox?.parentElement;
    const setLinePointed = (pointed: boolean): void => {
      line.toggleAttribute(POINTED, pointed);
    };
    const setPointed = (pointed: boolean): void => {
      box?.toggleAttribute(POINTED, pointed);
      item?.toggleAttribute(POINTED, pointed);
      setLinePointed(pointed);
    };
    const isPointed = (): boolean => isPointedAt(from);
    const tracking =
      placement === "side"
        ? watchSideCapsule({
            line,
            lineIsClear,
            setPointed,
            setLinePointed,
            isPointed,
          })
        : watchEdgeCapsule({
            rail,
            edge: placement,
            lineIsClear,
            line,
            bubble,
            column,
            box,
            end: align === "end",
            setPointed,
            isPointed,
          });
    const stopFollowing = followPointer(from, tracking.enter, tracking.leave);
    // Escape on one of its keys hands the focus back to the bubble, without
    // a key's ring, so the actions go once the pointer is off the row, even
    // while that key's label shows. A menu or card open from them takes its
    // own Escape first.
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || box === null) return;
      if (line.querySelector("[aria-expanded=true]") !== null) return;
      event.preventDefault();
      box.focus({ preventScroll: true, focusVisible: false });
    };
    line.addEventListener("keydown", escape);
    // A menu opening or closing here, as its trigger's `data-state` says,
    // gives the pane to this bubble's actions or hands it back; so does its
    // trigger going away with the menu open (the host no longer offering it).
    const markMenuOpen = (): void => {
      pane?.toggleAttribute(MENU_OPEN, pane.querySelector(OPEN_MENU) !== null);
    };
    const menus = new MutationObserver(() => {
      markMenuOpen();
      tracking.release?.();
    });
    menus.observe(line, {
      attributes: true,
      attributeFilter: ["data-state"],
      childList: true,
      subtree: true,
    });
    return () => {
      menus.disconnect();
      // A line removed with its menu open hands the pane back once it is gone.
      if (pane?.hasAttribute(MENU_OPEN)) queueMicrotask(markMenuOpen);
      stopFollowing();
      tracking.stop();
      line.removeEventListener("keydown", escape);
    };
  }, [bubble, pane, placement, align]);
  const line = useMemo(
    (): CourierActionLine => ({ size: "icon-xs", tooltipBoundary: pane }),
    [pane],
  );
  if (placement === "touch") {
    return (
      <CourierBubbleTouchLine
        align={align}
        actions={props.children}
        bubble={bubble}
      />
    );
  }
  return (
    <CourierActionLineContext value={line}>
      <div
        ref={railRef}
        data-courier-capsule-rail=""
        className={cn(
          "pointer-events-none absolute z-10",
          placement === "side" && SIDE_RAIL,
          placement === "bottom" &&
            "flex flex-col justify-end data-courier-top:justify-start data-courier-top:[&>[data-courier-line]]:top-0 data-courier-top:[&>[data-courier-line]]:bottom-auto!",
        )}
      >
        <div
          ref={lineRef}
          data-testid="courier-bubble-line"
          data-courier-line=""
          style={bottom === undefined ? undefined : { bottom }}
          className={cn(
            CAPSULE,
            SHOWN_WHILE_POINTED,
            placement === "side" && SIDE_STICKY,
            placement === "top" && "top-0",
          )}
          onFocus={() => {
            holdsFocus.current = true;
          }}
          onBlur={() => {
            holdsFocus.current = false;
          }}
        >
          <div
            data-testid="courier-bubble-actions"
            className="flex items-center gap-0.5"
          >
            {props.children}
          </div>
        </div>
      </div>
    </CourierActionLineContext>
  );
}
