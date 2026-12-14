import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import {
  Check,
  Copy,
  MessageSquarePlus,
  MessagesSquare,
  MoreHorizontal,
  Reply,
} from "lucide-react";
import type { CourierChatScope } from "@/components/courier/courier-chat-scope";
import { COURIER_CHAT_TILE_SELECTOR } from "@/components/courier/courier-message-details";
import {
  CourierActionLineContext,
  useCourierActionLine,
  useCourierTouchLine,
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
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  createBotThread,
  viewersThreadAt,
  type BotThreadAnchor,
} from "@/lib/bots-in-tasks/start-thread";
import { cn } from "@/lib/utils";
import { focusIntroComposer } from "@/components/task-bots/intro-choices";
import {
  setCourierReply,
  type CourierQuotedMessage,
} from "@/stores/courier/courier-reply-store";

/**
 * On the touch line: shown while its bubble holds focus or one of its menus
 * is open.
 */
const OPEN_ON_POINT =
  "pointer-events-none opacity-0 transition-opacity group-hover/courier-bubble:pointer-events-auto group-hover/courier-bubble:opacity-100 group-focus-within/courier-bubble:pointer-events-auto group-focus-within/courier-bubble:opacity-100 has-data-[state=open]:pointer-events-auto has-data-[state=open]:opacity-100";

/**
 * Off a touch screen: shown while the pointer is anywhere on the bubble's row
 * of the list ({@link ROW_BOX}), over the bubble (`data-courier-bubble-box`)
 * or over the strip and the 8px between them, unless a menu opened from
 * another bubble's actions is open in the pane ({@link MENU_OPEN}); while a
 * key's focus is on the bubble or on one of its actions; and while a menu
 * opened from one of them is open. A click leaves nothing that shows them:
 * the bubble takes focus from a click, and only a key's focus
 * (`:focus-visible`) counts; a card the pointer opened hands no focus back as
 * it closes. They fade in over 150ms and out over 100ms, and stop taking the
 * pointer at once.
 */
const SHOWN_WHILE_POINTED = cn(
  "pointer-events-none opacity-0 transition-opacity duration-100 ease-in motion-reduce:transition-none",
  "not-in-[[data-courier-menu-open]]:group-has-[[data-courier-bubble-box]:hover]/courier-bubble:pointer-events-auto not-in-[[data-courier-menu-open]]:group-has-[[data-courier-bubble-box]:hover]/courier-bubble:opacity-100 not-in-[[data-courier-menu-open]]:group-has-[[data-courier-bubble-box]:hover]/courier-bubble:duration-150 not-in-[[data-courier-menu-open]]:group-has-[[data-courier-bubble-box]:hover]/courier-bubble:ease-out",
  "not-in-[[data-courier-menu-open]]:in-[[data-courier-row-box]:hover]:pointer-events-auto not-in-[[data-courier-menu-open]]:in-[[data-courier-row-box]:hover]:opacity-100 not-in-[[data-courier-menu-open]]:in-[[data-courier-row-box]:hover]:duration-150 not-in-[[data-courier-menu-open]]:in-[[data-courier-row-box]:hover]:ease-out",
  "not-in-[[data-courier-menu-open]]:hover:pointer-events-auto not-in-[[data-courier-menu-open]]:hover:opacity-100 not-in-[[data-courier-menu-open]]:hover:duration-150 not-in-[[data-courier-menu-open]]:hover:ease-out",
  "group-has-[[data-courier-bubble-box]:focus-visible]/courier-bubble:pointer-events-auto group-has-[[data-courier-bubble-box]:focus-visible]/courier-bubble:opacity-100 group-has-[[data-courier-bubble-box]:focus-visible]/courier-bubble:duration-150 group-has-[[data-courier-bubble-box]:focus-visible]/courier-bubble:ease-out",
  "has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:opacity-100 has-[:focus-visible]:duration-150 has-[:focus-visible]:ease-out",
  "has-data-[state=open]:pointer-events-auto has-data-[state=open]:opacity-100 has-data-[state=open]:duration-150 has-data-[state=open]:ease-out",
);

/**
 * The touch line: no room while its bubble holds no focus and none of its
 * menus is open, and a finger's height while either is. Its buttons stay in
 * the tab order, so tabbing into one opens it. It gives its room back 300ms
 * after the bubble lets go of focus, not at once: a tap on what is drawn under
 * it takes focus as the finger lands, and the item must not move up from under
 * the finger before the tap ends there.
 */
const OPEN_ON_TAP =
  "h-0 overflow-hidden transition-[height,margin-top] delay-300 duration-0 group-focus-within/courier-bubble:mt-0.5 group-focus-within/courier-bubble:h-8 group-focus-within/courier-bubble:overflow-visible group-focus-within/courier-bubble:delay-0 has-data-[state=open]:mt-0.5 has-data-[state=open]:h-8 has-data-[state=open]:overflow-visible has-data-[state=open]:delay-0";

const LINE =
  "flex max-w-full min-w-0 shrink-0 items-center gap-2 px-1 text-ui-xs text-muted-foreground";

/**
 * The strip beside the bubble: 28px buttons with no gap, transparent, quiet
 * until pointed at, foreground with the ring under a key's focus.
 */
const BESIDE = cn(
  "absolute z-10 flex -translate-y-1/2 items-center text-muted-foreground [&_button:focus-visible]:text-foreground",
  // The 8px between the bubble and the strip is the strip's to the pointer,
  // so the pointer crosses from one to the other without the strip going.
  "before:absolute before:inset-y-0 before:w-2",
);

/**
 * The float on the bubble's bottom edge, where there is no room beside it:
 * 20px buttons 6px apart (12px between the two pairs) on an 18px surface that
 * reaches 11px into the bubble's 13px border and bottom inset, so clear of
 * its last line and its time, and 7px into the 8px under it. It takes no room.
 */
const ON_THE_EDGE = cn(
  "absolute -bottom-2 z-10 flex h-5 items-center px-1 text-foreground/78 [&_svg]:stroke-[1.75]",
  "before:absolute before:inset-x-0 before:inset-y-px before:-z-10 before:rounded-[0.375rem] before:bg-background before:shadow-[0_1px_3px_rgb(0_0_0/0.16),0_0_2px_rgb(0_0_0/0.10)] dark:before:bg-[color-mix(in_oklab,var(--foreground)_8%,var(--background))]",
  "[&_button:is(:hover,:focus-visible)]:bg-foreground/9 [&_button:is(:hover,:focus-visible)]:text-foreground [&_button:focus-visible]:border-transparent [&_button:focus-visible]:ring-[1.5px] [&_button:focus-visible]:ring-ring [&_button:focus-visible]:ring-inset",
);

/** The element a bubble and its actions are one group in. */
const BUBBLE_GROUP = "[data-courier-bubble-group]";

/** The bubble's own box, the part of the group the pointer shows them from. */
const BUBBLE_BOX = "[data-courier-bubble-box]";

/**
 * The box around a row of a bot's conversation (`ChatTimelineRow`), which
 * {@link SHOWN_WHILE_POINTED} reads hovered (`in-[…]`): as wide as the list
 * and with no gap to the next row's, so the pointer is on one row wherever it
 * is level with it, beside the reading column too. A row holds at most one
 * bubble: a bot's turn is cut into a row per text block
 * (`assistantTurnPartCuts`).
 */
const ROW_BOX = "[data-courier-row-box]";

/**
 * Set on the pane while a menu opened from a bubble's actions is open there:
 * that bubble's actions stay shown, and no other bubble's show from the
 * pointer until it closes.
 */
const MENU_OPEN = "data-courier-menu-open";

/** A menu opened from a bubble's actions, open now. */
const OPEN_MENU = "[data-courier-line] [data-state=open]";

/** Where a bubble's actions stand off a touch screen. */
type EdgePlacement = "beside" | "edge";

/** What the touch line tells its actions. */
const TOUCH_LINE: CourierActionLine = { size: "icon", tooltipBoundary: null };

/**
 * A bubble's actions, shown while the bubble is pointed at, holds a key's
 * focus or has one of its menus open, inside the `group/courier-bubble`
 * element (marked `data-courier-bubble-group`) that holds them both. The
 * bubble's time is inside the bubble, so nothing shows at rest.
 *
 * Driven by a mouse they are a strip beside the bubble, on the side away from
 * its sender's edge, 8px from it and centred on it, where the room the bubble
 * leaves in its column fits the strip; otherwise a float on the bubble's
 * bottom edge. Neither takes room, so nothing moves when they show. The line
 * is drawn at the `edge`: inside the box that holds just the bubble
 * (`bubble`), whose room is measured in `column`. On the touch line
 * ({@link useCourierTouchLine}) it is drawn `below` the bubble and its thread
 * instead, and opens on a tap, in place, growing its row while it is open. A
 * bubble draws both places; each draws only its own.
 */
export function CourierBubbleLine(props: {
  readonly place: "edge" | "below";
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
  if (props.actions === null) return null;
  if (touch !== (props.place === "below")) return null;
  if (!touch) {
    return (
      <CourierBubbleEdgeLine
        align={props.align}
        actions={props.actions}
        bubble={props.bubble}
        column={props.column}
      />
    );
  }
  return (
    <CourierActionLineContext value={TOUCH_LINE}>
      <div
        data-testid="courier-bubble-line"
        // On touch its actions get a finger-sized hit area.
        data-mobile-shell-touch-scope=""
        className={cn(
          LINE,
          props.align === "end" ? "flex-row-reverse self-end" : "self-start",
          OPEN_ON_TAP,
        )}
      >
        <div
          data-testid="courier-bubble-actions"
          className={cn("flex items-center gap-0.5", OPEN_ON_POINT)}
        >
          {props.actions}
        </div>
      </div>
    </CourierActionLineContext>
  );
}

function CourierBubbleEdgeLine(props: {
  readonly align: "start" | "end";
  readonly actions: ReactNode;
  readonly bubble: HTMLElement | null;
  readonly column: HTMLElement | null;
}): ReactNode {
  const { bubble, column } = props;
  const end = props.align === "end";
  const lineRef = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<EdgePlacement>("beside");
  const [pane, setPane] = useState<Element | null>(null);
  useLayoutEffect(() => {
    const line = lineRef.current;
    if (line === null || bubble === null || column === null) return;
    const tile = line.closest(COURIER_CHAT_TILE_SELECTOR);
    setPane(tile);
    let scroller: HTMLElement | null = null;
    let current: EdgePlacement = "beside";
    // Measured, never read from the window's width: the strip stands beside
    // the bubble wherever the room the bubble leaves fits it, whatever is
    // showing now. A change of place is drawn whole: React commits the new
    // place's classes and sizes (`flushSync` outside a commit) before its
    // offsets are set, so no frame paints one place's classes at the other's
    // offsets.
    const place = (inCommit: boolean): void => {
      const next: EdgePlacement =
        roomBeside(bubble, column, end) >= stripWidthBeside(line) - 0.5
          ? "beside"
          : "edge";
      if (next !== current) {
        current = next;
        if (inCommit) setPlacement(next);
        else flushSync(() => setPlacement(next));
      }
      if (next === "beside") placeBeside(line, bubble, end, scroller);
      else clearPlace(line);
    };
    const placeNow = (): void => {
      place(false);
    };
    place(true);
    const observer = new ResizeObserver(placeNow);
    observer.observe(bubble);
    observer.observe(column);
    // Its buttons change with what the message offers (Edit comes and goes):
    // watched by which buttons it holds, not by its size, which a change of
    // place itself changes inside the size observer's own notification.
    const buttons = new MutationObserver(placeNow);
    buttons.observe(line, { childList: true, subtree: true });
    // While it shows, a tall bubble's strip keeps to the part of the bubble
    // in view as the list scrolls, resizes or changes the message box over
    // its foot (`--transcript-end-inset` on the list).
    const group = line.closest(BUBBLE_GROUP);
    const box = group?.querySelector(BUBBLE_BOX) ?? null;
    let view: ResizeObserver | null = null;
    let inset: MutationObserver | null = null;
    // Declared, so `follow` (hoisted, as `stop` needs it) keeps it non-null.
    const strip: HTMLElement = line;
    function follow(): void {
      if (showing(group, strip)) placeNow();
      else stop();
    }
    function stop(): void {
      scroller?.removeEventListener("scroll", follow);
      view?.disconnect();
      inset?.disconnect();
      view = null;
      inset = null;
    }
    const begin = (): void => {
      scroller ??= scrollParent(line);
      placeNow();
      if (scroller === null || view !== null) return;
      scroller.addEventListener("scroll", follow, { passive: true });
      view = new ResizeObserver(follow);
      view.observe(scroller);
      inset = new MutationObserver(follow);
      inset.observe(scroller, { attributes: true, attributeFilter: ["style"] });
    };
    // The pointer shows them from anywhere on the row, which it enters before
    // the bubble.
    const rowBox = line.closest(ROW_BOX);
    rowBox?.addEventListener("pointerenter", begin);
    box?.addEventListener("pointerenter", begin);
    box?.addEventListener("focusin", begin);
    line.addEventListener("focusin", begin);
    // A menu opening or closing here, as its trigger's `data-state` says,
    // gives the pane to this bubble's actions or hands it back.
    const markMenuOpen = (): void => {
      tile?.toggleAttribute(MENU_OPEN, tile.querySelector(OPEN_MENU) !== null);
    };
    const menus = new MutationObserver(markMenuOpen);
    menus.observe(line, {
      attributes: true,
      attributeFilter: ["data-state"],
      subtree: true,
    });
    // Drawn while they already show, as when a bubble finishes streaming
    // under the pointer: no pointer enters, so it follows from here.
    if (showing(group, line)) begin();
    return () => {
      observer.disconnect();
      buttons.disconnect();
      menus.disconnect();
      // A line removed with its menu open hands the pane back once it is gone.
      queueMicrotask(markMenuOpen);
      rowBox?.removeEventListener("pointerenter", begin);
      box?.removeEventListener("pointerenter", begin);
      box?.removeEventListener("focusin", begin);
      line.removeEventListener("focusin", begin);
      stop();
    };
  }, [bubble, column, end]);
  const line = useMemo(
    (): CourierActionLine => ({
      size: placement === "beside" ? "icon-sm" : "icon-2xs",
      tooltipBoundary: pane,
    }),
    [pane, placement],
  );
  return (
    <CourierActionLineContext value={line}>
      <div
        ref={lineRef}
        data-testid="courier-bubble-line"
        data-courier-line=""
        data-placement={placement}
        className={cn(
          placement === "beside"
            ? cn(BESIDE, end ? "before:left-full" : "before:right-full")
            : cn(ON_THE_EDGE, end ? "right-5" : "left-5"),
          SHOWN_WHILE_POINTED,
        )}
      >
        <div
          data-testid="courier-bubble-actions"
          className={cn("flex items-center", placement === "edge" && "gap-1.5")}
        >
          {props.actions}
        </div>
      </div>
    </CourierActionLineContext>
  );
}

/** The app's rem, which the strip's sizes are set in. */
function remPx(): number {
  return Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
}

/** How much a transform scales `element` on screen. */
function screenScale(element: HTMLElement): number {
  if (element.offsetWidth === 0) return 1;
  return element.getBoundingClientRect().width / element.offsetWidth;
}

/** The room the bubble leaves in its column on the side away from its sender. */
function roomBeside(
  bubble: HTMLElement,
  column: HTMLElement,
  end: boolean,
): number {
  const b = bubble.getBoundingClientRect();
  const c = column.getBoundingClientRect();
  return (end ? b.left - c.left : c.right - b.right) / screenScale(column);
}

/**
 * What the strip beside the bubble needs: its 8px gap, 28px per button and,
 * between the two pairs, a 1px rule with 4px clear on each side.
 */
function stripWidthBeside(line: HTMLElement): number {
  const rem = remPx();
  const buttons = line.querySelectorAll("button").length;
  const divider = line.querySelector("[data-courier-action-divider]") !== null;
  return rem * (0.5 + 1.75 * buttons) + (divider ? rem * 0.5 + 1 : 0);
}

/**
 * Stands the strip 8px beside the bubble and centred on it, or, for a bubble
 * taller than the part of it in view, centred on that part.
 */
function placeBeside(
  line: HTMLElement,
  bubble: HTMLElement,
  end: boolean,
  scroller: HTMLElement | null,
): void {
  const holder = line.offsetParent;
  if (!(holder instanceof HTMLElement)) return;
  const scale = screenScale(holder);
  const rem = remPx();
  const b = bubble.getBoundingClientRect();
  const h = holder.getBoundingClientRect();
  const gap = rem * 0.5;
  if (end) {
    line.style.right = `${(h.right - b.left) / scale + gap}px`;
    line.style.left = "";
  } else {
    line.style.left = `${(b.right - h.left) / scale + gap}px`;
    line.style.right = "";
  }
  let centre = (b.top + b.bottom) / 2;
  if (scroller !== null) {
    const view = visibleTranscript(scroller);
    const half = (rem * 1.75 * scale) / 2;
    const top = Math.max(b.top, view.top);
    const bottom = Math.min(b.bottom, view.bottom);
    if (bottom > top) {
      // Within the part of the bubble in view, and wholly in view even where
      // that part is shorter than the strip.
      centre =
        bottom - top >= 2 * half
          ? Math.min(Math.max(centre, top + half), bottom - half)
          : (top + bottom) / 2;
      centre = Math.min(Math.max(centre, view.top + half), view.bottom - half);
    }
  }
  line.style.top = `${(centre - h.top) / scale}px`;
}

function clearPlace(line: HTMLElement): void {
  line.style.left = "";
  line.style.right = "";
  line.style.top = "";
}

/** The part of the list in view: above the message box over its foot. */
function visibleTranscript(scroller: HTMLElement): {
  readonly top: number;
  readonly bottom: number;
} {
  const rect = scroller.getBoundingClientRect();
  const inset = Number.parseFloat(
    getComputedStyle(scroller).getPropertyValue("--transcript-end-inset"),
  );
  const foot = Number.isFinite(inset) ? inset * screenScale(scroller) : 0;
  return { top: rect.top, bottom: rect.bottom - foot };
}

function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let at = element.parentElement; at !== null; at = at.parentElement) {
    const overflow = getComputedStyle(at).overflowY;
    if (overflow === "auto" || overflow === "scroll") return at;
  }
  return null;
}

/** Whether the actions show now, as {@link SHOWN_WHILE_POINTED} decides. */
function showing(group: Element | null, line: HTMLElement): boolean {
  const box = group?.querySelector(BUBBLE_BOX) ?? null;
  const pointed =
    line.closest(`[${MENU_OPEN}]`) === null &&
    (line.closest(`${ROW_BOX}:hover`) !== null ||
      box?.matches(":hover") === true ||
      line.matches(":hover"));
  return (
    pointed ||
    box?.matches(":focus-visible") === true ||
    line.querySelector(":focus-visible") !== null ||
    line.querySelector("[data-state=open]") !== null
  );
}

/**
 * Between a bubble's conversation actions (Reply, the thread) and its
 * utility ones (details, copy, Edit): a 1px rule with 4px clear on each side
 * in the strip beside the bubble, a wider gap in the float on its edge, and
 * nothing on the touch line.
 */
function CourierActionDivider(): ReactNode {
  const { size } = useCourierActionLine();
  if (size === "icon") return null;
  return (
    <span
      aria-hidden
      data-courier-action-divider=""
      className={
        size === "icon-sm" ? "mx-1 h-4 w-px shrink-0 bg-input" : "w-0 shrink-0"
      }
    />
  );
}

/**
 * An entry of a bubble's More: copying the bubble's text, with whether a copy
 * just landed. A person's bubble draws Edit after its More, so a second entry,
 * which makes More a menu, has to keep Edit ahead of that menu.
 */
export interface CourierBubbleMoreEntry {
  readonly kind: "copy-text";
  readonly copied: boolean;
  readonly onCopy: () => void;
}

/**
 * The actions on a bubble, the bot's or the person's, for the line under it:
 * reply with a quote that names `author` and carries `quoted`, so the reply's
 * quote leads back to this bubble, react to a bot's bubble (`react`), start a
 * thread from it or open the one it has, open the message's details as `details` draws them, and the entries
 * of its More.
 */
export function CourierBubbleActions(props: {
  readonly scope: CourierChatScope;
  readonly author: string;
  readonly anchor: BotThreadAnchor;
  readonly quoted: CourierQuotedMessage;
  readonly details: ReactNode;
  readonly more: ReadonlyArray<CourierBubbleMoreEntry>;
  /** React, after Reply, on a bubble the person may react to; else `null`. */
  readonly react: ReactNode;
}): ReactNode {
  const { scope, anchor } = props;
  const hasThread = useEpicStore(
    (s) =>
      viewersThreadAt(s.chats.byId, scope.botChatId, anchor.messageId) !== null,
  );
  return (
    <>
      <BubbleActionButton
        label="Reply"
        onClick={() => {
          setCourierReply(
            { hostId: scope.hostId, chatId: scope.chatId },
            { author: props.author, text: anchor.text, quoted: props.quoted },
          );
          focusIntroComposer(scope.chatId);
        }}
      >
        <Reply className="size-3.5" aria-hidden />
      </BubbleActionButton>
      {props.react}
      {scope.canCreateThread ? (
        <BubbleActionButton
          label={hasThread ? "Open thread" : "Create thread"}
          onClick={() => {
            createBotThread(scope.taskId, scope.botChatId, anchor);
          }}
        >
          {/* Touch shows no tooltip, so the icon alone tells opening the
              thread (its own mark) from starting one. */}
          {hasThread ? (
            <MessagesSquare className="size-3.5" aria-hidden />
          ) : (
            <MessageSquarePlus className="size-3.5" aria-hidden />
          )}
        </BubbleActionButton>
      ) : null}
      <CourierActionDivider />
      {props.details}
      <CourierBubbleMore entries={props.more} />
    </>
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
          <Button type="button" variant="ghost" size={size} aria-label="More">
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
