import { useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import {
  Check,
  Copy,
  MessageSquarePlus,
  MoreHorizontal,
  Reply,
} from "lucide-react";
import type { CourierChatScope } from "@/components/courier/courier-chat-scope";
import { COURIER_CHAT_TILE_SELECTOR } from "@/components/courier/courier-message-details";
import { CourierFocusMenuItem } from "@/components/courier/courier-focus-menu";
import {
  beforeAccessMark,
  useCourierFocusMenu,
} from "@/components/courier/use-courier-focus-menu";
import { useCourierSiblingThreads } from "@/components/courier/courier-sibling-threads";
import { CourierBubbleTouchLine } from "@/components/courier/courier-touch-actions";
import { useCopyTextEntry } from "@/components/courier/use-copy-text-entry";
import {
  CourierActionLineContext,
  useCourierActionLine,
  useCourierTouchLine,
  actionTabIndex,
  ownHitArea,
  type CourierActionLine,
} from "@/components/courier/use-courier-touch-line";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  createBotThread,
  viewersThreadAt,
  type BotThreadAnchor,
} from "@/lib/bots-in-tasks/start-thread";
import { watchAfterLayout } from "@/lib/dom/after-layout";
import { cn } from "@/lib/utils";
import { ThreadGlyph } from "@/components/task-bots/thread-glyph";
import { useEpicStore } from "@/hooks/use-epic-store";
import { focusIntroComposer } from "@/components/task-bots/intro-choices";
import {
  setCourierReply,
  type CourierQuotedMessage,
} from "@/stores/courier/courier-reply-store";

/**
 * Off a touch screen: shown while the pointer is anywhere on the bubble's row
 * of the list ({@link POINTED}), the bubble and the capsule on its edge
 * included, unless a menu opened from another bubble's actions is open in the
 * pane ({@link MENU_OPEN}); while a
 * key's focus is on the bubble or on one of its actions; and while a menu
 * opened from one of them is open. A click leaves nothing that shows them:
 * the bubble takes focus from a click, and only a key's focus
 * (`:focus-visible`) counts; a card the pointer opened hands no focus back as
 * it closes. They fade in over 140ms and out over 100ms, and stop taking the
 * pointer at once. Only the keys take the pointer, never the capsule's shell
 * or the gaps between them. While the pointer shows them over another
 * control ({@link YIELD}) they are not drawn and take no pointer at all.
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
 * 2px apart, 16px icons, the keys quiet until pointed at, focused or holding
 * an open menu. The hairline is drawn inside its box (`inset`). It is
 * sticky inside its rail ({@link CAPSULE_RAIL}), so it stays in view while the
 * bubble's top is scrolled away.
 */
const CAPSULE = cn(
  "sticky top-0 rounded-full p-1",
  "bg-canvas shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--foreground)_12%,transparent),0_2px_4px_rgb(0_0_0/0.05),0_6px_16px_rgb(0_0_0/0.09)] dark:bg-[color-mix(in_oklab,var(--foreground)_6%,var(--canvas))]",
  "text-[color-mix(in_oklab,var(--foreground)_81%,var(--canvas))] [&_svg]:size-4 [&_svg]:stroke-[1.8]",
  "[&_button]:rounded-full [&_button]:transition-colors [&_button]:duration-90 [&_button]:ease-out [&_button:is(:hover,:focus-visible,[data-state=open])]:bg-[color-mix(in_oklab,var(--foreground)_10%,var(--canvas))] [&_button:is(:hover,:focus-visible,[data-state=open])]:text-foreground",
  "[&_button:focus-visible]:border-transparent [&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-ring [&_button:focus-visible]:ring-inset",
);

/**
 * How far the capsule's lower edge reaches into its bubble: the bubble's 1px
 * border and its 0.75rem top inset (`COURIER_BOT_BUBBLE`, and the person's
 * bubble alike), which end above its first line, so the capsule covers no
 * text. The rest of the capsule stands over the gap above the bubble.
 */
const CAPSULE_OVERLAP_REM = 0.75;
const CAPSULE_OVERLAP_BORDER_PX = 1;

/** How far in from the bubble's far side the capsule stands, clear of its rounded corner. */
const CAPSULE_CORNER_REM = 1.25;

/** The name over the run a row opens (`courier-row-author.tsx`). */
const AUTHOR_NAME = "[data-courier-author-name]";

/**
 * What a key must never stand over, so that a click meant for it lands on
 * it: anything a pointer acts on, an author's name, and a control the rail
 * already stops above ({@link CAPSULE_STOP}).
 */
const CONTROL = [
  "a[href]",
  "button",
  "summary",
  "input",
  "select",
  "textarea",
  '[role="button"]',
  '[role="link"]',
  AUTHOR_NAME,
  "[data-courier-capsule-stop]",
].join(", ");

/**
 * Set on the capsule while the pointer shows it over another control: it is
 * not drawn and takes no pointer, so the click goes to the control beneath.
 */
const YIELD = "data-yield";

/**
 * Where the capsule stands, inside its bubble, when its place on the top
 * edge would stand over a control above the bubble: as it stands while held
 * at the top of a scrolled bubble, over the end of the first line.
 */
const CAPSULE_DROP_PX = 4;

/**
 * Where a capsule the pointer shows stands. A hover tries them in this order
 * and takes the first that stands over no control: on the bubble's top edge
 * at the corner away from its sender; dropped just inside the bubble's top;
 * on the top edge at the sender's corner; inside the bubble under the quote
 * strip it leads with, which the dropped place always stands over.
 */
type CapsulePlace = "edge" | "dropped" | "far-edge" | "below-quote";

/** The places tried after the top edge, in order. */
const CAPSULE_FALLBACKS: ReadonlyArray<CapsulePlace> = [
  "dropped",
  "far-edge",
  "below-quote",
];

/** The quote strip a bubble leads with (`CourierQuoteStrip`). */
const QUOTE_STRIP = "[data-courier-quote-strip]";

/**
 * A control at the foot of a bubble the capsule must never stand over, such
 * as a clamped message's Show more: the capsule's rail ends above it.
 */
const CAPSULE_STOP = "[data-courier-capsule-stop]";

/** The room the rail leaves above a {@link CAPSULE_STOP}. */
const CAPSULE_STOP_GAP_PX = 4;

/**
 * The column the capsule is sticky in: from the capsule's place on the
 * bubble's top edge down to the bubble's foot (or a {@link CAPSULE_STOP}
 * above it), as wide as the capsule. While the bubble's top is out of view
 * the capsule stays at the top of the part in view, and it never leaves its
 * own bubble. It takes no pointer and draws nothing of its own.
 */
const CAPSULE_RAIL = "pointer-events-none absolute z-10";

/** The element a bubble and its actions are one group in. */
const BUBBLE_GROUP = "[data-courier-bubble-group]";

/** The bubble's own box, the part of the group the pointer shows them from. */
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
function useMarkPointedBubble(bubble: HTMLElement | null): void {
  useLayoutEffect(() => {
    const row = bubble?.closest<HTMLElement>(ROW_BOX) ?? null;
    const box =
      bubble?.closest(BUBBLE_GROUP)?.querySelector(BUBBLE_BOX) ?? null;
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
  }, [bubble]);
}

/** A menu opened from a bubble's actions, open now. */
const OPEN_MENU = "[data-courier-line] [data-state=open]";

/**
 * A bubble's actions. Driven by a mouse they show while the bubble is pointed
 * at, holds a key's focus or has one of its menus open, inside the
 * `group/courier-bubble` element (marked `data-courier-bubble-group`) that
 * holds them both, in a capsule on the bubble's top edge at the corner away
 * from its sender. On a touch screen ({@link useCourierTouchLine}) a tap on
 * the bubble shows them over the conversation instead
 * ({@link CourierBubbleTouchLine}). They take no room, so nothing moves when
 * they show. The bubble's time is inside the bubble, so nothing shows at
 * rest. The line is drawn inside the box that holds just the bubble
 * (`bubble`), and kept inside its column (`column`).
 */
export function CourierBubbleLine(props: {
  readonly align: "start" | "end";
  readonly actions: ReactNode;
  /**
   * The bubble and its column, once drawn: held by their owner's callback
   * refs, because both are drawn around the line, and a ref on an element
   * around it is not yet set when the line is first laid out.
   */
  readonly bubble: HTMLElement | null;
  readonly column: HTMLElement | null;
}): ReactNode {
  const touch = useCourierTouchLine();
  useMarkPointedBubble(touch && props.actions !== null ? props.bubble : null);
  if (props.actions === null) return null;
  if (touch) {
    return (
      <CourierBubbleTouchLine
        align={props.align}
        actions={props.actions}
        bubble={props.bubble}
      />
    );
  }
  return (
    <CourierBubbleCapsule
      align={props.align}
      actions={props.actions}
      bubble={props.bubble}
      column={props.column}
    />
  );
}

function CourierBubbleCapsule(props: {
  readonly align: "start" | "end";
  readonly actions: ReactNode;
  readonly bubble: HTMLElement | null;
  readonly column: HTMLElement | null;
}): ReactNode {
  const { bubble, column } = props;
  const end = props.align === "end";
  const railRef = useRef<HTMLDivElement>(null);
  const lineRef = useRef<HTMLDivElement>(null);
  // The pane a key's label stays inside.
  const pane = useMemo(
    () => column?.closest(COURIER_CHAT_TILE_SELECTOR) ?? null,
    [column],
  );
  useLayoutEffect(() => {
    const rail = railRef.current;
    const line = lineRef.current;
    if (rail === null || line === null || bubble === null || column === null) {
      return;
    }
    const group = column.closest(BUBBLE_GROUP);
    const box = group?.querySelector<HTMLElement>(BUBBLE_BOX) ?? null;
    const rowBox = column.closest<HTMLElement>(ROW_BOX);
    // Drawn outside a list, a bubble has no row: it and its capsule stand in.
    const pointedFrom = rowBox === null ? [box, line] : [rowBox];
    const row = column.closest<HTMLElement>("[data-row-key]");
    const pointedParts = [line, box, rowBox?.parentElement ?? null];
    const setPointed = (pointed: boolean): void => {
      for (const part of pointedParts) part?.toggleAttribute(POINTED, pointed);
    };
    // Before anything is measured, so that a capsule drawn anew under a
    // resting pointer is there at once instead of fading in.
    setPointed(isPointedAt(pointedFrom));
    // Its place for the hover under way: off the top edge's first corner
    // while that would stand over a control.
    let place: CapsulePlace = "edge";
    // Its place depends on the bubble, its column and its own width alone, not
    // on the scroll: it moves only when one of them changes size, or when a
    // hover gives it another place.
    let placed = false;
    const placement = (): (() => void) | null => {
      // A bubble not laid out has no place to measure: its actions keep their
      // place until it is.
      if (bubble.getBoundingClientRect().width === 0) return null;
      const stand = capsulePlacement({
        rail,
        line,
        bubble,
        column,
        end,
        place,
      });
      if (stand === null) return null;
      return () => {
        placed = true;
        stand();
      };
    };
    const placeNow = (): void => {
      placement()?.();
    };
    // Placed once the bubble is laid out, before it is painted, and again as a
    // size changes; a capsule the pointer shows is then checked again, as it
    // may now stand over a control or have left one. Every capsule in the list
    // is measured before any is moved.
    const afterLayout = watchAfterLayout([bubble, column, line], () => {
      const stand = placement();
      return () => {
        stand?.();
        recheck();
      };
    });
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
    // Held at the top of the list while its bubble's top edge is above it.
    const held = (): boolean =>
      line.getBoundingClientRect().top > rail.getBoundingClientRect().top + 1;
    // Whether the capsule stands over a control where it is. Over the
    // bubble's text (held at the top of the list, or inside the bubble) the
    // check intersects rects, as a short link can lie under any part of a key.
    // At the sender's corner it stands only on the top edge itself, never held
    // over the text, and beside what its row draws there outside the bubble,
    // an author's name among them, which no part of a key may meet.
    const blockedAt = (): boolean => {
      if (place !== "far-edge") {
        return overControl(line, row, !onTopEdge(place) || held());
      }
      return (
        held() ||
        overControl(line, row, false) ||
        (row !== null && controlUnder(line, row, keyRects(line), bubble))
      );
    };
    // Shown by the pointer, the capsule never stands over another control.
    // As the hover begins, before any click, it takes the first of its places
    // that is clear (`CapsulePlace`), else it yields. While it shows, the
    // list's scroll moves a capsule held at the top, so each frame of scroll
    // checks again whether it yields; it moves nothing.
    const settle = (fresh: boolean): void => {
      if (shownByKey(box, line)) {
        line.removeAttribute(YIELD);
        return;
      }
      // A hover or a focus can come before the first placement, and nothing
      // may be checked where the capsule does not yet stand.
      if (fresh && place !== "edge") {
        place = "edge";
        placeNow();
      } else if (!placed) {
        placeNow();
      }
      let blocked = blockedAt();
      if (blocked && fresh) {
        const hasQuote = bubble.querySelector(QUOTE_STRIP) !== null;
        for (const next of CAPSULE_FALLBACKS) {
          if (next === "below-quote" && !hasQuote) continue;
          place = next;
          placeNow();
          blocked = blockedAt();
          if (!blocked) break;
        }
        // With no place clear it yields where it is checked again as the
        // bubble scrolls or changes: inside the bubble's top.
        if (blocked && place !== "dropped") {
          place = "dropped";
          placeNow();
        }
      }
      if (line.hasAttribute(YIELD) !== blocked) {
        line.toggleAttribute(YIELD, blocked);
      }
    };
    let scroller: HTMLElement | null = null;
    let frame = 0;
    // Moving with its bubble, a capsule keeps what lies under it; only one
    // held at the top of the list moves over the bubble's text, and one that
    // yielded there is checked again once it moves with its bubble.
    const onScroll = (): void => {
      if (frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (held() || line.hasAttribute(YIELD)) settle(false);
      });
    };
    // While the pointer is on the row, a change of the bubble's own content
    // (a streaming message rewritten in place, keeping its size) can bring a
    // link under a key where the capsule stands, so whether it yields there is
    // checked again, at most once a frame; it moves nothing. The capsule's own
    // keys changing is not such a change.
    let changed = 0;
    const content = new MutationObserver((records) => {
      if (records.every((record) => line.contains(record.target))) return;
      if (changed !== 0) return;
      changed = requestAnimationFrame(() => {
        changed = 0;
        settle(false);
      });
    });
    const enter = (): void => {
      settle(true);
      setPointed(true);
      scroller ??= line.closest<HTMLElement>(SCROLLER);
      scroller?.addEventListener("scroll", onScroll, { passive: true });
      content.observe(bubble, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    };
    const leave = (): void => {
      setPointed(false);
      scroller?.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
      frame = 0;
      content.disconnect();
      cancelAnimationFrame(changed);
      changed = 0;
    };
    const focused = (): void => {
      settle(false);
    };
    // A key's focus or an open menu showed the capsule without the check;
    // once it lets go with the pointer still on the row, the pointer shows it,
    // so it is checked as a new hover is, after the focus has settled. So is
    // a capsule placed under a pointer already resting on its row, which no
    // pointer entered: it follows the scroll from then on as well.
    function recheck(): void {
      if (isPointedAt(pointedFrom)) enter();
    }
    let released = 0;
    const release = (): void => {
      cancelAnimationFrame(released);
      released = requestAnimationFrame(recheck);
    };
    const stopFollowing = followPointer(pointedFrom, enter, leave);
    line.addEventListener("focusin", focused);
    box?.addEventListener("focusin", focused);
    line.addEventListener("focusout", release);
    box?.addEventListener("focusout", release);
    line.addEventListener("keydown", escape);
    // A menu opening or closing here, as its trigger's `data-state` says,
    // gives the pane to this bubble's actions or hands it back; so does its
    // trigger going away with the menu open (the host no longer offering it).
    const markMenuOpen = (): void => {
      pane?.toggleAttribute(MENU_OPEN, pane.querySelector(OPEN_MENU) !== null);
    };
    const menus = new MutationObserver(() => {
      markMenuOpen();
      release();
    });
    menus.observe(line, {
      attributes: true,
      attributeFilter: ["data-state"],
      childList: true,
      subtree: true,
    });
    return () => {
      afterLayout.stop();
      menus.disconnect();
      // A line removed with its menu open hands the pane back once it is gone.
      queueMicrotask(markMenuOpen);
      stopFollowing();
      line.removeEventListener("focusin", focused);
      line.removeEventListener("focusout", release);
      box?.removeEventListener("focusout", release);
      cancelAnimationFrame(released);
      box?.removeEventListener("focusin", focused);
      line.removeEventListener("keydown", escape);
      leave();
    };
  }, [bubble, column, end, pane]);
  const line = useMemo(
    (): CourierActionLine => ({ size: "icon-xs", tooltipBoundary: pane }),
    [pane],
  );
  return (
    <CourierActionLineContext value={line}>
      <div ref={railRef} data-courier-capsule-rail="" className={CAPSULE_RAIL}>
        <div
          ref={lineRef}
          data-testid="courier-bubble-line"
          data-courier-line=""
          className={cn(CAPSULE, SHOWN_WHILE_POINTED)}
        >
          <div
            data-testid="courier-bubble-actions"
            className="flex items-center gap-0.5"
          >
            {props.actions}
          </div>
        </div>
      </div>
    </CourierActionLineContext>
  );
}

/** The list the capsule's bubble scrolls in. */
const SCROLLER = '[data-testid="chat-messages-scroll"]';

/**
 * Whether a key's focus or a menu open from its keys shows the capsule: then
 * a key, not the pointer, is acting, and the capsule never yields.
 */
function shownByKey(box: HTMLElement | null, line: HTMLElement): boolean {
  return (
    box?.matches(":focus-visible") === true ||
    line.querySelector(":focus-visible, [data-state=open]") !== null
  );
}

/**
 * Whether any key of the capsule stands over another control. On the top
 * edge, what lies under a key's lower half is the bubble's own border and
 * inset, and its upper half rises over the row above, outside the bubble: each
 * key is hit-tested beneath the capsule at its centre and top corners. Over
 * the bubble's text (`overText`: held at the top of the list or dropped into
 * the bubble) the capsule stands within its own row, so the rects of the row's
 * controls are intersected with the keys' rects instead: a link has a rect per
 * line it wraps over, and any overlap at all counts. An author's name counts
 * where its text is, not across its whole line.
 */
function overControl(
  line: HTMLElement,
  row: HTMLElement | null,
  overText: boolean,
): boolean {
  const keys = keyRects(line);
  if (overText && row !== null) return controlUnder(line, row, keys, null);
  for (const r of keys) {
    const midX = (r.left + r.right) / 2;
    const points: ReadonlyArray<readonly [number, number]> = [
      [midX, (r.top + r.bottom) / 2],
      [r.left + 1, r.top + 1],
      [r.right - 1, r.top + 1],
    ];
    for (const [x, y] of points) {
      if (controlAt(line, x, y)) return true;
    }
  }
  return false;
}

/** The rects of the capsule's keys that are drawn. */
function keyRects(line: HTMLElement): readonly DOMRect[] {
  const keys: DOMRect[] = [];
  for (const key of line.querySelectorAll<HTMLElement>("button")) {
    const r = key.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) keys.push(r);
  }
  return keys;
}

/**
 * Whether a rect of any control in `row`, other than the capsule's and those
 * inside `skipped`, meets a key.
 */
function controlUnder(
  line: HTMLElement,
  row: HTMLElement,
  keys: readonly DOMRect[],
  skipped: HTMLElement | null,
): boolean {
  for (const control of row.querySelectorAll<HTMLElement>(CONTROL)) {
    if (line.contains(control)) continue;
    if (skipped?.contains(control) === true) continue;
    // An engine without `checkVisibility` (older WebKit in the phone's web
    // view) counts each control as visible; one under `display: none` still
    // has no rects to meet a key.
    if (
      typeof control.checkVisibility === "function" &&
      !control.checkVisibility({ visibilityProperty: true })
    ) {
      continue;
    }
    for (const rect of controlRects(control)) {
      if (rect.width === 0 || rect.height === 0) continue;
      for (const key of keys) {
        if (
          rect.left < key.right &&
          key.left < rect.right &&
          rect.top < key.bottom &&
          key.top < rect.bottom
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

/** A control's rects: per line for an inline one; a name's, its text's. */
function controlRects(control: HTMLElement): readonly DOMRect[] {
  if (!control.matches(AUTHOR_NAME))
    return Array.from(control.getClientRects());
  const range = document.createRange();
  range.selectNodeContents(control);
  return Array.from(range.getClientRects());
}

function controlAt(line: HTMLElement, x: number, y: number): boolean {
  const under = document
    .elementsFromPoint(x, y)
    .find((element) => !line.contains(element));
  const control = under?.closest<HTMLElement>(CONTROL) ?? null;
  if (control === null || line.contains(control)) return false;
  if (!control.matches(AUTHOR_NAME)) return true;
  const range = document.createRange();
  range.selectNodeContents(control);
  return Array.from(range.getClientRects()).some(
    (rect) =>
      x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom,
  );
}

/** The app's rem, which the capsule's place is set in. */
function remPx(): number {
  return Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
}

/** How much a transform scales `element` on screen. */
function screenScale(element: HTMLElement): number {
  if (element.offsetWidth === 0) return 1;
  return element.getBoundingClientRect().width / element.offsetWidth;
}

/**
 * The capsule and what it is placed against: its bubble, the bubble's column
 * and whether the bubble stands at the column's end (the person's own).
 */
interface CapsuleParts {
  readonly rail: HTMLElement;
  readonly line: HTMLElement;
  readonly bubble: HTMLElement;
  readonly column: HTMLElement;
  readonly end: boolean;
  readonly place: CapsulePlace;
}

function onTopEdge(place: CapsulePlace): boolean {
  return place === "edge" || place === "far-edge";
}

/**
 * Measures where the capsule stands at `place` and returns what puts it there: on the bubble's top edge, its lower edge
 * {@link CAPSULE_OVERLAP_REM} into the bubble, or inside the bubble,
 * {@link CAPSULE_DROP_PX} under its top or under the quote strip it leads
 * with; kept inside the column. On a bubble wide enough for it, it ends
 * {@link CAPSULE_CORNER_REM} in from the corner away from the sender, or for
 * `far-edge` from the sender's corner. On a narrower one it starts there and
 * reaches out past that corner. This places its rail ({@link CAPSULE_RAIL});
 * the capsule follows the scroll inside it by CSS.
 */
function capsulePlacement(parts: CapsuleParts): (() => void) | null {
  const { rail, line, bubble, column, end, place } = parts;
  const holder = rail.offsetParent;
  if (!(holder instanceof HTMLElement)) return null;
  const scale = screenScale(holder);
  const rem = remPx() * scale;
  const width = line.offsetWidth * scale;
  const height = line.offsetHeight * scale;
  const b = bubble.getBoundingClientRect();
  const c = column.getBoundingClientRect();
  const h = holder.getBoundingClientRect();
  const corner = CAPSULE_CORNER_REM * rem;
  const fitsInside = b.width >= width + 2 * corner;
  const quote =
    place === "below-quote" ? bubble.querySelector(QUOTE_STRIP) : null;
  const top = onTopEdge(place)
    ? b.top +
      CAPSULE_OVERLAP_REM * rem +
      CAPSULE_OVERLAP_BORDER_PX * scale -
      height
    : (quote?.getBoundingClientRect().bottom ?? b.top) +
      CAPSULE_DROP_PX * scale;
  // The corner the capsule stands at is the bubble's left one.
  const atLeft = end !== (place === "far-edge");
  const wanted = atLeft
    ? b.left + corner - (fitsInside ? 0 : width)
    : b.right - corner - (fitsInside ? width : 0);
  const left = Math.max(c.left, Math.min(wanted, c.right - width));
  const stop = bubble.querySelector<HTMLElement>(CAPSULE_STOP);
  const foot =
    stop === null
      ? b.bottom
      : stop.getBoundingClientRect().top - CAPSULE_STOP_GAP_PX * scale;
  return () => {
    rail.style.left = `${(left - h.left) / scale}px`;
    rail.style.top = `${(top - h.top) / scale}px`;
    rail.style.height = `${(Math.max(foot, top + height) - top) / scale}px`;
  };
}

/**
 * An entry of a bubble's More: copying the bubble's text, with whether a copy
 * just landed.
 */
export interface CourierBubbleMoreEntry {
  readonly kind: "copy-text";
  readonly copied: boolean;
  readonly onCopy: () => void;
}

function CourierReplyActionButton(props: {
  readonly scope: CourierChatScope;
  readonly author: string;
  readonly text: string;
  readonly quoted: CourierQuotedMessage;
}): ReactNode {
  const { scope, author, text, quoted } = props;
  return (
    <BubbleActionButton
      label="Reply"
      onClick={() => {
        setCourierReply(
          { hostId: scope.hostId, chatId: scope.chatId },
          { author, text, quoted },
        );
        focusIntroComposer(scope.chatId);
      }}
    >
      <Reply className="size-3.5" aria-hidden />
    </BubbleActionButton>
  );
}

/**
 * The actions on a question card in a bot's conversation: reply with a quote
 * targeting the question's block, and copy the question text.
 */
export function CourierQuestionBubbleActions(props: {
  readonly scope: CourierChatScope;
  readonly blockId: string;
  readonly text: string;
}): ReactNode {
  const copyText = useCopyTextEntry(props.text);
  return (
    <>
      <CourierReplyActionButton
        scope={props.scope}
        author={props.scope.botName}
        text={props.text}
        quoted={{ kind: "block", blockId: props.blockId }}
      />
      <CourierBubbleMore entries={[copyText]} />
    </>
  );
}

/**
 * The actions on a bubble, the bot's or the person's, in this order: reply
 * with a quote that names `author` and carries `quoted`, so the reply's quote
 * leads back to this bubble; react to a bot's bubble (`react`) or edit the
 * person's own (`edit`); start a thread from it or open the one it has; open
 * the message's details as `details` draws them; and the entries of its More.
 * On a touch screen Edit comes last instead, after the entries of More.
 */
export function CourierBubbleActions(props: {
  readonly scope: CourierChatScope;
  readonly author: string;
  readonly anchor: BotThreadAnchor;
  /**
   * The transcript row a thread in a thread is cut by, on the bot's own reply;
   * `null` on any other bubble.
   */
  readonly rowId: string | null;
  readonly quoted: CourierQuotedMessage;
  readonly details: ReactNode;
  readonly more: ReadonlyArray<CourierBubbleMoreEntry>;
  /** React, after Reply, on a bubble the person may react to; else `null`. */
  readonly react: ReactNode;
  /**
   * Edit, after Reply off a touch screen and last on one, on the person's own
   * message they may edit; else `null`.
   */
  readonly edit: ReactNode;
}): ReactNode {
  const { scope, anchor } = props;
  // A touch screen's dock keeps Edit last, after Copy text.
  const touch = useCourierActionLine().size === "icon-sm-touch";
  return (
    <>
      <CourierReplyActionButton
        scope={scope}
        author={props.author}
        text={anchor.text}
        quoted={props.quoted}
      />
      {props.react}
      {touch ? null : props.edit}
      <CourierCreateThreadButton
        scope={scope}
        anchor={anchor}
        rowId={props.rowId}
      />
      {props.details}
      <CourierBubbleMore entries={props.more} />
      {touch ? props.edit : null}
    </>
  );
}

/**
 * Create thread, where the scope starts one. In the bot's own conversation it
 * starts a thread of the bot from this bubble's message (`anchor`), or opens
 * the person's thread from it when the app knows of one. In a thread it is on
 * the bot's own replies alone: it starts another thread of the same bot,
 * forked from this one through the reply's finished turn (`rowId`), a new one
 * at each press, and is not offered on a row with no finished turn to cut at
 * yet.
 */
function CourierCreateThreadButton(props: {
  readonly scope: CourierChatScope;
  readonly anchor: BotThreadAnchor;
  readonly rowId: string | null;
}): ReactNode {
  const { scope, anchor } = props;
  const inBotChat = scope.botChatId === scope.chatId;
  const siblings = useCourierSiblingThreads();
  const hasThread = useEpicStore(
    (s) =>
      inBotChat &&
      viewersThreadAt(s.chats.byId, scope.botChatId, anchor.messageId) !== null,
  );
  if (!scope.canCreateThread) return null;
  if (inBotChat) {
    return (
      <BubbleActionButton
        label={hasThread ? "Open thread" : "Create thread"}
        onClick={() => {
          createBotThread(scope.taskId, scope.botChatId, anchor, null);
        }}
      >
        {/* Touch shows no tooltip, so the icon alone tells opening the
            thread (its own mark) from starting one. */}
        {hasThread ? (
          <ThreadGlyph className="size-3.5" aria-hidden />
        ) : (
          <MessageSquarePlus className="size-3.5" aria-hidden />
        )}
      </BubbleActionButton>
    );
  }
  if (props.rowId === null) return null;
  const cut = siblings?.cuts.get(props.rowId);
  if (siblings === null || cut === undefined) return null;
  return (
    <BubbleActionButton
      label="Create thread"
      onClick={() => {
        siblings.start(cut, anchor.text);
      }}
    >
      <MessageSquarePlus className="size-3.5" aria-hidden />
    </BubbleActionButton>
  );
}

/**
 * A bubble's More on its own. It is all a person's bubble offers while the
 * host has not accepted it: a reply's quote and a thread both point at a
 * message in the conversation, and until it is accepted the message may never
 * be there. With no entries it draws nothing, and an entry that can stand on
 * its own is drawn as its own button in place of a menu that would hold only
 * it.
 */
export function CourierBubbleMore(props: {
  readonly entries: ReadonlyArray<CourierBubbleMoreEntry>;
}): ReactNode {
  const { size, tooltipBoundary } = useCourierActionLine();
  if (props.entries.length === 0) return null;
  const alone =
    props.entries.length === 1 ? soleEntryButton(props.entries[0]) : null;
  if (alone !== null) return alone;
  return (
    <DropdownMenu>
      <TooltipWrapper
        label="More"
        side="top"
        sideOffset={undefined}
        align={undefined}
        collisionBoundary={tooltipBoundary}
      >
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size={size}
            aria-label="More"
            data-own-hit-area={ownHitArea(size)}
            tabIndex={actionTabIndex(size)}
          >
            <MoreHorizontal className="size-3.5" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
      </TooltipWrapper>
      <DropdownMenuContent align="start">
        {props.entries.map((entry) => (
          <MoreMenuItem key={entry.kind} entry={entry} />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function MoreMenuItem(props: {
  readonly entry: CourierBubbleMoreEntry;
}): ReactNode {
  return (
    <DropdownMenuItem onSelect={props.entry.onCopy}>Copy text</DropdownMenuItem>
  );
}

/** The button an entry is drawn as when it is More's only one. */
function soleEntryButton(entry: CourierBubbleMoreEntry): ReactNode {
  return <CopyTextButton entry={entry} />;
}

/**
 * Copies the bubble's text, showing a check while the copy has just landed,
 * which a status beside it announces.
 */
function CopyTextButton(props: {
  readonly entry: CourierBubbleMoreEntry;
}): ReactNode {
  return (
    <>
      <BubbleActionButton label="Copy text" onClick={props.entry.onCopy}>
        {props.entry.copied ? (
          <Check className="size-3.5" aria-hidden />
        ) : (
          <Copy className="size-3.5" aria-hidden />
        )}
      </BubbleActionButton>
      <span className="sr-only" role="status">
        {props.entry.copied ? "Copied" : ""}
      </span>
    </>
  );
}

/** A bubble action, sized by the line it is drawn in. */
export function BubbleActionButton(props: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const { size, tooltipBoundary } = useCourierActionLine();
  const focusMenu = useCourierFocusMenu();
  if (focusMenu !== null) {
    return (
      <CourierFocusMenuItem
        menu={focusMenu}
        label={props.label}
        onSelect={props.onClick}
        icon={props.children}
      />
    );
  }
  return (
    <TooltipWrapper
      label={props.label}
      side="top"
      sideOffset={undefined}
      align={undefined}
      collisionBoundary={tooltipBoundary}
    >
      <Button
        type="button"
        variant="ghost"
        size={size}
        aria-label={props.label}
        data-before-access={beforeAccessMark(props.label)}
        data-own-hit-area={ownHitArea(size)}
        tabIndex={actionTabIndex(size)}
        onMouseDown={(event) => {
          event.preventDefault();
        }}
        onClick={props.onClick}
      >
        {props.children}
      </Button>
    </TooltipWrapper>
  );
}
