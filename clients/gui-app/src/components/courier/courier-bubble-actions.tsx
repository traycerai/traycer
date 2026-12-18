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
  MoreHorizontal,
  Reply,
} from "lucide-react";
import type { CourierChatScope } from "@/components/courier/courier-chat-scope";
import { COURIER_CHAT_TILE_SELECTOR } from "@/components/courier/courier-message-details";
import {
  courierCapsuleFoldPx,
  courierCapsuleGapPx,
  courierCapsuleRowRoomPx,
} from "@/components/courier/courier-strip-room";
import { CourierFocusMenuItem } from "@/components/courier/courier-focus-menu";
import { useCourierFocusMenu } from "@/components/courier/use-courier-focus-menu";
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
  type BotThreadAnchor,
} from "@/lib/bots-in-tasks/start-thread";
import { cn } from "@/lib/utils";
import { focusIntroComposer } from "@/components/task-bots/intro-choices";
import {
  setCourierReply,
  type CourierQuotedMessage,
} from "@/stores/courier/courier-reply-store";

/**
 * Off a touch screen: shown while the pointer is anywhere on the bubble's row
 * of the list ({@link ROW_BOX}), over the bubble (`data-courier-bubble-box`)
 * or over the capsule and the 8px between them, unless a menu opened from
 * another bubble's actions is open in the pane ({@link MENU_OPEN}); while a
 * key's focus is on the bubble or on one of its actions; and while a menu
 * opened from one of them is open. A click leaves nothing that shows them:
 * the bubble takes focus from a click, and only a key's focus
 * (`:focus-visible`) counts; a card the pointer opened hands no focus back as
 * it closes. They fade in over 140ms and out over 100ms, and stop taking the
 * pointer at once.
 */
const SHOWN_WHILE_POINTED = cn(
  "pointer-events-none opacity-0 transition-opacity duration-100 ease-in motion-reduce:transition-none",
  "not-in-[[data-courier-menu-open]]:group-has-[[data-courier-bubble-box]:hover]/courier-bubble:pointer-events-auto not-in-[[data-courier-menu-open]]:group-has-[[data-courier-bubble-box]:hover]/courier-bubble:opacity-100 not-in-[[data-courier-menu-open]]:group-has-[[data-courier-bubble-box]:hover]/courier-bubble:duration-140 not-in-[[data-courier-menu-open]]:group-has-[[data-courier-bubble-box]:hover]/courier-bubble:ease-[cubic-bezier(0.2,0.75,0.25,1)]",
  "not-in-[[data-courier-menu-open]]:in-[[data-courier-row-box]:hover]:pointer-events-auto not-in-[[data-courier-menu-open]]:in-[[data-courier-row-box]:hover]:opacity-100 not-in-[[data-courier-menu-open]]:in-[[data-courier-row-box]:hover]:duration-140 not-in-[[data-courier-menu-open]]:in-[[data-courier-row-box]:hover]:ease-[cubic-bezier(0.2,0.75,0.25,1)]",
  "not-in-[[data-courier-menu-open]]:hover:pointer-events-auto not-in-[[data-courier-menu-open]]:hover:opacity-100 not-in-[[data-courier-menu-open]]:hover:duration-140 not-in-[[data-courier-menu-open]]:hover:ease-[cubic-bezier(0.2,0.75,0.25,1)]",
  "group-has-[[data-courier-bubble-box]:focus-visible]/courier-bubble:pointer-events-auto group-has-[[data-courier-bubble-box]:focus-visible]/courier-bubble:opacity-100 group-has-[[data-courier-bubble-box]:focus-visible]/courier-bubble:duration-140 group-has-[[data-courier-bubble-box]:focus-visible]/courier-bubble:ease-[cubic-bezier(0.2,0.75,0.25,1)]",
  "has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:opacity-100 has-[:focus-visible]:duration-140 has-[:focus-visible]:ease-[cubic-bezier(0.2,0.75,0.25,1)]",
  "has-data-[state=open]:pointer-events-auto has-data-[state=open]:opacity-100 has-data-[state=open]:duration-140 has-data-[state=open]:ease-[cubic-bezier(0.2,0.75,0.25,1)]",
);

/**
 * The capsule: a raised surface of the chat's own ground (`--canvas`, a step
 * lighter in a dark theme) on a hairline and a soft shadow, a 4px shell
 * around 28px keys with no gap, 16px icons, the keys quiet until pointed at,
 * focused or holding an open menu. The hairline is drawn inside its box
 * (`inset`): the box is kept inside its row, which paints nothing outside its
 * own box, and a same-sender row's top is the bubble's, so a hairline drawn
 * outside the box lost its top there. The 8px between it and the bubble is
 * the capsule's to the pointer (`before:`), so the pointer crosses from one
 * to the other without it going.
 */
const CAPSULE = cn(
  "absolute z-10 p-1 before:absolute before:inset-y-0 before:w-2 before:content-['']",
  "bg-canvas shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--foreground)_12%,transparent),0_2px_4px_rgb(0_0_0/0.05),0_6px_16px_rgb(0_0_0/0.09)] dark:bg-[color-mix(in_oklab,var(--foreground)_6%,var(--canvas))]",
  "text-[color-mix(in_oklab,var(--foreground)_81%,var(--canvas))] [&_svg]:size-4 [&_svg]:stroke-[1.8]",
  "[&_button]:transition-colors [&_button]:duration-90 [&_button]:ease-out [&_button:is(:hover,:focus-visible,[data-state=open])]:bg-[color-mix(in_oklab,var(--foreground)_10%,var(--canvas))] [&_button:is(:hover,:focus-visible,[data-state=open])]:text-foreground",
  "[&_button:focus-visible]:border-transparent [&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-ring [&_button:focus-visible]:ring-inset",
);

/**
 * The float on the bubble's bottom edge, where neither capsule fits beside
 * it: 20px buttons 6px apart (12px between the two pairs) on an 18px surface
 * that reaches 11px into the bubble's 13px border and bottom inset, so clear
 * of its last line and its time, and 7px into the 8px under it. It takes no
 * room.
 */
const ON_THE_EDGE = cn(
  "absolute -bottom-2 z-10 flex h-5 items-center px-1 text-foreground/78 [&_svg]:stroke-[1.75]",
  "before:absolute before:inset-x-0 before:inset-y-px before:-z-10 before:rounded-[0.375rem] before:bg-background before:shadow-[0_1px_3px_rgb(0_0_0/0.16),0_0_2px_rgb(0_0_0/0.10)] dark:before:bg-[color-mix(in_oklab,var(--foreground)_8%,var(--background))]",
  "[&_button:is(:hover,:focus-visible)]:bg-foreground/9 [&_button:is(:hover,:focus-visible)]:text-foreground [&_button:focus-visible]:border-transparent [&_button:focus-visible]:ring-[1.5px] [&_button:focus-visible]:ring-ring [&_button:focus-visible]:ring-inset",
);

/** Each form's look, by the side the bubble stands on. */
const FORM: Record<
  CapsuleForm,
  { readonly start: string; readonly end: string }
> = {
  // One row: a pill of round keys.
  beside: {
    start: cn(
      CAPSULE,
      "rounded-[1.125rem] [&_button]:rounded-full before:right-full",
    ),
    end: cn(
      CAPSULE,
      "rounded-[1.125rem] [&_button]:rounded-full before:left-full",
    ),
  },
  // Two rows of three: Reply, named, over two columns, then the rest.
  fold: {
    start: cn(
      CAPSULE,
      "rounded-[0.75rem] [&_button]:rounded-[0.5rem] before:right-full",
    ),
    end: cn(
      CAPSULE,
      "rounded-[0.75rem] [&_button]:rounded-[0.5rem] before:left-full",
    ),
  },
  edge: {
    start: cn(ON_THE_EDGE, "left-5"),
    end: cn(ON_THE_EDGE, "right-5"),
  },
};

/** The keys' layout in each form. */
const KEYS: Record<CapsuleForm, string> = {
  beside: "flex items-center",
  fold: "grid grid-cols-[repeat(3,1.75rem)] [&>button:first-child]:col-span-2 [&>button:first-child]:w-auto [&>button:first-child]:gap-0.5",
  edge: "flex items-center gap-1.5",
};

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

/** The row itself, which paints nothing outside its own box. */
const ROW = "[data-row-key]";

/**
 * Set on the pane while a menu opened from a bubble's actions is open there:
 * that bubble's actions stay shown, and no other bubble's show from the
 * pointer until it closes.
 */
const MENU_OPEN = "data-courier-menu-open";

/** A menu opened from a bubble's actions, open now. */
const OPEN_MENU = "[data-courier-line] [data-state=open]";

/**
 * Where a bubble's actions stand off a touch screen: the capsule in one row
 * beside the bubble where the room the bubble leaves fits it; else folded
 * into two rows beside it where that fits the room and the row's height;
 * else the float on the bubble's bottom edge.
 */
type CapsuleForm = "beside" | "fold" | "edge";

/**
 * A bubble's actions. Driven by a mouse they show while the bubble is pointed
 * at, holds a key's focus or has one of its menus open, inside the
 * `group/courier-bubble` element (marked `data-courier-bubble-group`) that
 * holds them both, on the side away from its sender's edge, in the form the
 * room around the bubble takes ({@link CapsuleForm}). On a touch screen
 * ({@link useCourierTouchLine}) a tap on the bubble shows them over the
 * conversation instead ({@link CourierBubbleTouchLine}). None of them takes
 * room, so nothing moves when they show. The bubble's time is inside the
 * bubble, so nothing shows at rest. The line is drawn inside the box that
 * holds just the bubble (`bubble`), whose room is measured in `column`.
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
  const lineRef = useRef<HTMLDivElement>(null);
  const [form, setForm] = useState<CapsuleForm>("beside");
  // Places the capsule again once a change of form has drawn it in the new
  // form's size.
  const placeAgain = useRef<(() => void) | null>(null);
  // The pane a key's label stays inside.
  const pane = useMemo(
    () => column?.closest(COURIER_CHAT_TILE_SELECTOR) ?? null,
    [column],
  );
  useLayoutEffect(() => {
    const line = lineRef.current;
    if (line === null || bubble === null || column === null) return;
    const group = column.closest(BUBBLE_GROUP);
    const box = group?.querySelector<HTMLElement>(BUBBLE_BOX) ?? null;
    const row = column.closest<HTMLElement>(ROW);
    let scroller: HTMLElement | null = null;
    let current: CapsuleForm = "beside";
    const parts: CapsuleParts = { line, bubble, column, row, end };
    // Measured, never read from the window's width: the form follows the room
    // the bubble leaves and the row's height, whatever is showing now. A
    // change of form is drawn whole: React commits the new form's classes
    // (`flushSync` outside a commit) before its offsets are set, so no frame
    // paints one form's classes at the other's offsets.
    const place = (inCommit: boolean): void => {
      // A bubble not laid out has no room to measure: its actions keep their
      // form and place until it is.
      if (bubble.getBoundingClientRect().width === 0) return;
      const next = capsuleForm(parts);
      if (next !== current) {
        current = next;
        if (inCommit) setForm(next);
        else flushSync(() => setForm(next));
      }
      if (next === "edge") clearPlace(line);
      else placeCapsule(parts, next, scroller);
    };
    const placeNow = (): void => {
      place(false);
    };
    placeAgain.current = placeNow;
    place(true);
    const observer = new ResizeObserver(placeNow);
    observer.observe(bubble);
    observer.observe(column);
    // Its buttons change with what the message offers (Edit comes and goes):
    // watched by which buttons it holds, not by its size, which a change of
    // form itself changes inside the size observer's own notification.
    const buttons = new MutationObserver(placeNow);
    buttons.observe(line, { childList: true, subtree: true });
    // While it shows, a tall bubble's capsule keeps to the part of the bubble
    // in view as the list scrolls, resizes or changes the message box over
    // its foot (`--transcript-end-inset` on the list).
    let view: ResizeObserver | null = null;
    let inset: MutationObserver | null = null;
    // Declared, so `follow` (hoisted, as `stop` needs it) keeps it non-null.
    const capsule: HTMLElement = line;
    const rowBox = column.closest(ROW_BOX);
    function follow(): void {
      if (showing(rowBox, box, capsule)) placeNow();
      else stop();
    }
    // Hidden only while it shows for a row too short in view to hold it: a
    // capsule left hidden would also leave the key's order.
    function stop(): void {
      scroller?.removeEventListener("scroll", follow);
      view?.disconnect();
      inset?.disconnect();
      view = null;
      inset = null;
      capsule.style.visibility = "";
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
    // Once the pointer has left and the capsule has faded out, so a capsule
    // hidden for a sliver of a row is not drawn again mid-fade.
    const leave = (): void => {
      Promise.all(capsule.getAnimations().map((fade) => fade.finished)).then(
        () => {
          if (!showing(rowBox, box, capsule)) stop();
        },
        () => undefined,
      );
    };
    // Escape on one of its keys hands the focus back to the bubble, without
    // a key's ring, so the actions go once the pointer is off the row, even
    // while that key's label shows. A menu or card open from them takes its
    // own Escape first.
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || box === null) return;
      if (capsule.querySelector("[aria-expanded=true]") !== null) return;
      event.preventDefault();
      box.focus({ preventScroll: true, focusVisible: false });
    };
    // The pointer shows them from anywhere on the row, which it enters before
    // the bubble.
    rowBox?.addEventListener("pointerenter", begin);
    rowBox?.addEventListener("pointerleave", leave);
    box?.addEventListener("pointerenter", begin);
    box?.addEventListener("focusin", begin);
    line.addEventListener("focusin", begin);
    line.addEventListener("keydown", escape);
    // A menu opening or closing here, as its trigger's `data-state` says,
    // gives the pane to this bubble's actions or hands it back; so does its
    // trigger going away with the menu open (the host no longer offering it).
    const markMenuOpen = (): void => {
      pane?.toggleAttribute(MENU_OPEN, pane.querySelector(OPEN_MENU) !== null);
    };
    const menus = new MutationObserver(markMenuOpen);
    menus.observe(line, {
      attributes: true,
      attributeFilter: ["data-state"],
      childList: true,
      subtree: true,
    });
    // Drawn while they already show, as when a bubble finishes streaming
    // under the pointer: no pointer enters, so it follows from here.
    if (showing(rowBox, box, line)) begin();
    return () => {
      placeAgain.current = null;
      observer.disconnect();
      buttons.disconnect();
      menus.disconnect();
      // A line removed with its menu open hands the pane back once it is gone.
      queueMicrotask(markMenuOpen);
      rowBox?.removeEventListener("pointerenter", begin);
      rowBox?.removeEventListener("pointerleave", leave);
      box?.removeEventListener("pointerenter", begin);
      box?.removeEventListener("focusin", begin);
      line.removeEventListener("focusin", begin);
      line.removeEventListener("keydown", escape);
      stop();
    };
  }, [bubble, column, end, pane]);
  // The first form a bubble takes is committed after its first placing.
  useLayoutEffect(() => {
    placeAgain.current?.();
  }, [form]);
  const line = useMemo(
    (): CourierActionLine => ({
      size: form === "edge" ? "icon-2xs" : "icon-sm",
      tooltipBoundary: pane,
    }),
    [form, pane],
  );
  return (
    <CourierActionLineContext value={line}>
      <div
        ref={lineRef}
        data-testid="courier-bubble-line"
        data-courier-line=""
        data-placement={form}
        className={cn(
          end ? FORM[form].end : FORM[form].start,
          SHOWN_WHILE_POINTED,
        )}
      >
        <div data-testid="courier-bubble-actions" className={KEYS[form]}>
          {props.actions}
        </div>
      </div>
    </CourierActionLineContext>
  );
}

/** The app's rem, which the capsule's sizes are set in. */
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
 * The capsule and what it is measured against: its bubble, the bubble's
 * column, the row it is in (`null` outside a list) and whether the bubble
 * stands at the column's end (the person's own).
 */
interface CapsuleParts {
  readonly line: HTMLElement;
  readonly bubble: HTMLElement;
  readonly column: HTMLElement;
  readonly row: HTMLElement | null;
  readonly end: boolean;
}

/** The form the actions take, for the buttons they hold now. */
function capsuleForm(parts: CapsuleParts): CapsuleForm {
  const { line, bubble, column, row, end } = parts;
  const rem = remPx();
  const room = roomBeside(bubble, column, end) + 0.5;
  const buttons = line.querySelectorAll("button").length;
  if (room >= courierCapsuleRowRoomPx(rem, buttons)) return "beside";
  const fold = courierCapsuleFoldPx(rem);
  // The row paints nothing outside its box, so the folded capsule stands
  // beside the bubble only where the row is tall enough to hold it.
  const rowHeight =
    row === null ? 0 : row.getBoundingClientRect().height / screenScale(row);
  if (room >= fold.width && rowHeight + 0.5 >= fold.height) return "fold";
  return "edge";
}

/**
 * Stands the capsule 8px beside the bubble: one row level with the bubble's
 * top, the fold centred on it; or, for a bubble taller than the part of it in
 * view, kept to that part. It stays wholly inside its own row, which paints
 * nothing outside its box, so a click on a button shown here never lands on
 * the next row; where the part of the row in view is shorter than the
 * capsule, it is not shown.
 */
function placeCapsule(
  parts: CapsuleParts,
  form: "beside" | "fold",
  scroller: HTMLElement | null,
): void {
  const { line, bubble, row, end } = parts;
  const holder = line.offsetParent;
  if (!(holder instanceof HTMLElement)) return;
  const scale = screenScale(holder);
  const gap = courierCapsuleGapPx(remPx()) * scale;
  const height = line.offsetHeight * scale;
  const b = bubble.getBoundingClientRect();
  const h = holder.getBoundingClientRect();
  if (end) {
    line.style.right = `${(h.right - b.left + gap) / scale}px`;
    line.style.left = "";
  } else {
    line.style.left = `${(b.right - h.left + gap) / scale}px`;
    line.style.right = "";
  }
  const view =
    scroller === null
      ? { top: Number.NEGATIVE_INFINITY, bottom: Number.POSITIVE_INFINITY }
      : visibleTranscript(scroller);
  const r = row?.getBoundingClientRect() ?? null;
  const room = {
    top: Math.max(r?.top ?? Number.NEGATIVE_INFINITY, view.top),
    bottom: Math.min(r?.bottom ?? Number.POSITIVE_INFINITY, view.bottom),
  };
  let top = form === "beside" ? b.top : (b.top + b.bottom - height) / 2;
  // Within the part of the bubble in view, where that part holds it.
  const shownTop = Math.max(b.top, room.top);
  const shownBottom = Math.min(b.bottom, room.bottom);
  if (shownBottom - shownTop >= height) {
    top = Math.min(Math.max(top, shownTop), shownBottom - height);
  }
  const fits = room.bottom - room.top >= height;
  if (fits) top = Math.min(Math.max(top, room.top), room.bottom - height);
  line.style.visibility = fits ? "" : "hidden";
  line.style.top = `${(top - h.top) / scale}px`;
}

function clearPlace(line: HTMLElement): void {
  line.style.left = "";
  line.style.right = "";
  line.style.top = "";
  line.style.visibility = "";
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
function showing(
  rowBox: Element | null,
  box: HTMLElement | null,
  line: HTMLElement,
): boolean {
  const pointed =
    line.closest(`[${MENU_OPEN}]`) === null &&
    (rowBox?.matches(":hover") === true ||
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
 * Between a bubble's conversation actions (Reply, the thread) and its utility
 * ones (details, copy): a wider gap in the float on the bubble's edge, and
 * nothing in the capsule or among a touch screen's 44px targets.
 */
function CourierActionDivider(): ReactNode {
  const { size } = useCourierActionLine();
  if (size !== "icon-2xs") return null;
  return (
    <span aria-hidden data-courier-action-divider="" className="w-0 shrink-0" />
  );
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
      {/* Named in the folded capsule, where Reply is two keys wide. */}
      <span
        aria-hidden
        className="hidden text-[0.75rem] font-normal in-data-[placement=fold]:inline"
      >
        Reply
      </span>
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
      <CourierActionDivider />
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
  /** The transcript row the bubble is in, which a thread in a thread is cut by. */
  readonly rowId: string;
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
      <CourierActionDivider />
      {props.details}
      <CourierBubbleMore entries={props.more} />
      {touch ? props.edit : null}
    </>
  );
}

/**
 * Create thread, where the scope starts one. In the bot's own conversation it
 * starts a thread of the bot from this bubble's message (`anchor`). In a
 * thread it is on the bot's bubbles alone: it starts another thread of the
 * same bot, forked from this one through the bubble's finished turn (`rowId`),
 * and is not offered on a row with no finished turn to cut at yet.
 */
function CourierCreateThreadButton(props: {
  readonly scope: CourierChatScope;
  readonly anchor: BotThreadAnchor;
  readonly rowId: string;
}): ReactNode {
  const { scope, anchor } = props;
  const siblings = useCourierSiblingThreads();
  if (!scope.canCreateThread) return null;
  let start: () => void;
  if (scope.botChatId === scope.chatId) {
    start = () => {
      createBotThread(scope.taskId, scope.botChatId, anchor, null);
    };
  } else {
    const cut = siblings?.cuts.get(props.rowId);
    if (siblings === null || cut === undefined) return null;
    start = () => {
      siblings.start(cut);
    };
  }
  return (
    <BubbleActionButton label="Create thread" onClick={start}>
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
