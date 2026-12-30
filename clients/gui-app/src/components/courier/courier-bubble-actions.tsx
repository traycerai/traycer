import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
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
import { scrollParent } from "@/components/courier/scroll-parent";
import { useOpenAfterMenu } from "@/components/chat/segments/use-open-after-menu";
import {
  CourierDotsMenuContext,
  useCourierButtonsFit,
  useCourierDotsMenu,
} from "@/components/courier/use-courier-action-room";
import { useCopyTextEntry } from "@/components/courier/use-copy-text-entry";
import {
  CourierActionLineContext,
  useCourierActionLine,
  useCourierTouchLine,
  actionTabIndex,
  ownHitArea,
  type CourierActionLine,
} from "@/components/courier/use-courier-touch-line";
import { usePaneFocused } from "@/components/epic-tabs/pane-visibility-context";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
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
 * of the list ({@link POINTED}), the bubble and the capsule beside it
 * included, unless something else lies over them ({@link lineIsClear}) or a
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
);

/**
 * The capsule: a pill of the chat's own ground (`--canvas`, a step lighter in
 * a dark theme) on a hairline and a soft shadow, a 4px shell around 24px keys
 * 2px apart (the widths `use-courier-action-room.ts` counts), 16px icons, the
 * keys quiet until pointed at, focused or holding an open menu. The hairline
 * is drawn inside its box (`inset`). It is sticky inside its rail
 * ({@link CAPSULE_RAIL}): while the bubble's top is scrolled away it stays in
 * view, just below the round eye at the top right of the conversation
 * (`CourierFloatingEye`).
 */
const CAPSULE = cn(
  "sticky top-[calc(var(--courier-eye-bottom,2rem)_+_0.5rem)] rounded-full p-1",
  "bg-canvas shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--foreground)_12%,transparent),0_2px_4px_rgb(0_0_0/0.05),0_6px_16px_rgb(0_0_0/0.09)] dark:bg-[color-mix(in_oklab,var(--foreground)_6%,var(--canvas))]",
  "text-[color-mix(in_oklab,var(--foreground)_81%,var(--canvas))] [&_svg]:size-4 [&_svg]:stroke-[1.8]",
  "[&_button]:rounded-full [&_button]:transition-colors [&_button]:duration-90 [&_button]:ease-out [&_button:is(:hover,:focus-visible,[data-state=open])]:bg-[color-mix(in_oklab,var(--foreground)_10%,var(--canvas))] [&_button:is(:hover,:focus-visible,[data-state=open])]:text-foreground",
  "[&_button:focus-visible]:border-transparent [&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-ring [&_button:focus-visible]:ring-inset",
);

/**
 * The column the capsule is sticky in: at the right of the box it is drawn in,
 * which is the bubble's own, and nearly as tall, so the capsule never leaves
 * its own bubble. It stands by the first line of a tall bubble and centred on
 * one too short for that. It takes no pointer and draws nothing of its own.
 */
const CAPSULE_RAIL =
  "pointer-events-none absolute inset-y-[min(0.4375rem,calc(50%_-_1rem))] left-full z-10 ml-1.5";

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

/**
 * Marks `parts` while the pointer is on `row`, from now on, and the bubble's
 * `line` with them while nothing lies over it ({@link lineIsClear}): what does
 * keeps its click, and a small scroll brings the line out from under it.
 * Returns what ends that.
 */
function markPointed(
  row: HTMLElement,
  parts: ReadonlyArray<Element | null>,
  line: HTMLElement | null,
): () => void {
  // The list the row scrolls in, found as the pointer enters it.
  let list: HTMLElement | null = null;
  let frame = 0;
  const markLine = (): void => {
    line?.toggleAttribute(POINTED, list === null || lineIsClear(line, list));
  };
  // The list moves under what lies over it while the pointer rests on the row.
  const moved = (): void => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(markLine);
  };
  const sized = new ResizeObserver(moved);
  const enter = (): void => {
    list = line === null ? null : scrollParent(line);
    for (const part of parts) part?.toggleAttribute(POINTED, true);
    markLine();
    if (list === null) return;
    list.addEventListener("scroll", moved, { passive: true });
    sized.observe(list);
  };
  const leave = (): void => {
    list?.removeEventListener("scroll", moved);
    sized.disconnect();
    cancelAnimationFrame(frame);
    for (const part of [...parts, line]) part?.toggleAttribute(POINTED, false);
  };
  const cameBack = (): void => {
    if (row.matches(":hover")) enter();
  };
  // Mouse events, as pointer events say the pointer left a row as soon as
  // something of it is dragged. A drag that ends off the row says nothing,
  // nor does the pointer coming straight back from there.
  const dropped = (): void => {
    if (row.matches(":hover")) return;
    leave();
    row.addEventListener("mousemove", cameBack, { once: true });
  };
  // At once, so that a capsule drawn anew under a resting pointer is there
  // instead of fading in.
  if (row.matches(":hover")) enter();
  row.addEventListener("mouseenter", enter);
  row.addEventListener("mouseleave", leave);
  row.addEventListener("dragend", dropped);
  return () => {
    row.removeEventListener("mouseenter", enter);
    row.removeEventListener("mouseleave", leave);
    row.removeEventListener("dragend", dropped);
    row.removeEventListener("mousemove", cameBack);
    leave();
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
    return markPointed(row, [box], null);
  }, [bubble]);
}

/** A menu opened from a bubble's actions, open now. */
const OPEN_MENU = "[data-courier-line] [data-state=open]";

/**
 * A bubble's actions. Driven by a mouse they show while the bubble is pointed
 * at, holds a key's focus or has one of its menus open, inside the
 * `group/courier-bubble` element (marked `data-courier-bubble-group`) that
 * holds them both, in a capsule at the bubble's right: its buttons, or where
 * the conversation has no room for them there (`CourierActionRoom`) three
 * dots that open the same actions. On a touch screen
 * ({@link useCourierTouchLine}) a tap on the bubble shows them over the
 * conversation instead ({@link CourierBubbleTouchLine}). They take no room, so
 * nothing moves when they show. The bubble's time is inside the bubble, so
 * nothing shows at rest. The line is drawn inside the box that holds just the
 * bubble (`bubble`), a positioned one.
 */
export function CourierBubbleLine(props: {
  /** The side the bubble stands on, which the touch screen's line keeps. */
  readonly align: "start" | "end";
  readonly actions: ReactNode;
  /**
   * The bubble, once drawn: held by its owner's callback ref, because it can
   * be drawn around the line, and a ref on an element around it is not yet set
   * when the line is first laid out.
   */
  readonly bubble: HTMLElement | null;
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
  return <CourierBubbleCapsule actions={props.actions} bubble={props.bubble} />;
}

function CourierBubbleCapsule(props: {
  readonly actions: ReactNode;
  readonly bubble: HTMLElement | null;
}): ReactNode {
  const { bubble } = props;
  const buttonsFit = useCourierButtonsFit();
  const lineRef = useRef<HTMLDivElement>(null);
  const holdsFocus = useRef(false);
  // The buttons and the dots give way to each other as the pane is resized: a
  // key's place among them goes on to the first of what is drawn now.
  useLayoutEffect(() => {
    if (!holdsFocus.current) return;
    lineRef.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [buttonsFit]);
  // The pane a key's label stays inside.
  const pane = useMemo(
    () => bubble?.closest(COURIER_CHAT_TILE_SELECTOR) ?? null,
    [bubble],
  );
  useLayoutEffect(() => {
    const line = lineRef.current;
    const group = bubble?.closest<HTMLElement>(BUBBLE_GROUP) ?? null;
    if (line === null || group === null) return;
    const box = group.querySelector<HTMLElement>(BUBBLE_BOX);
    // Drawn outside a list, a bubble has no row: its group stands in.
    const rowBox = group.closest<HTMLElement>(ROW_BOX);
    const stopMarking = markPointed(
      rowBox ?? group,
      [box, rowBox?.parentElement ?? null],
      line,
    );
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
    const menus = new MutationObserver(markMenuOpen);
    menus.observe(line, {
      attributes: true,
      attributeFilter: ["data-state"],
      childList: true,
      subtree: true,
    });
    return () => {
      menus.disconnect();
      // A line removed with its menu open hands the pane back once it is gone.
      queueMicrotask(markMenuOpen);
      stopMarking();
      line.removeEventListener("keydown", escape);
    };
  }, [bubble, pane]);
  const line = useMemo(
    (): CourierActionLine => ({ size: "icon-xs", tooltipBoundary: pane }),
    [pane],
  );
  return (
    <CourierActionLineContext value={line}>
      <div data-courier-capsule-rail="" className={CAPSULE_RAIL}>
        <div
          ref={lineRef}
          data-testid="courier-bubble-line"
          data-courier-line=""
          className={cn(CAPSULE, SHOWN_WHILE_POINTED)}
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
            {buttonsFit ? (
              props.actions
            ) : (
              <CourierActionDots>{props.actions}</CourierActionDots>
            )}
          </div>
        </div>
      </div>
    </CourierActionLineContext>
  );
}

/**
 * The three dots and the menu behind them: a bubble's actions, each drawn as a
 * row of it ({@link useCourierDotsMenu}). It closes with its message
 * ({@link CourierDotsMenuInView}).
 */
function CourierActionDots(props: { readonly children: ReactNode }): ReactNode {
  const { triggerRef, openAfterMenu, onCloseAutoFocus } = useOpenAfterMenu();
  const { tooltipBoundary } = useCourierActionLine();
  const [open, setOpen] = useState(false);
  const gone = useRef(false);
  const closeGone = useCallback((): void => {
    gone.current = true;
    setOpen(false);
  }, []);
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        gone.current = false;
        setOpen(next);
      }}
    >
      {open ? (
        <CourierDotsMenuInView dots={triggerRef} onGone={closeGone} />
      ) : null}
      <DropdownMenuTrigger asChild>
        <Button
          ref={triggerRef}
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Message actions"
          data-courier-action-dots=""
          // Opening the menu does nothing yet: what waits for the chat's
          // access is a row of it.
          data-before-access=""
        >
          <MoreHorizontal className="size-3.5" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-[min(90vw,12rem)]"
        collisionBoundary={tooltipBoundary}
        onCloseAutoFocus={(event) => {
          if (!gone.current) {
            onCloseAutoFocus(event);
            return;
          }
          // The chat stays where it was scrolled to.
          event.preventDefault();
          triggerRef.current?.focus({ preventScroll: true });
        }}
      >
        <CourierDotsMenuContext value={openAfterMenu}>
          {props.children}
        </CourierDotsMenuContext>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * While the menu behind the three `dots` is open: closes it (`onGone`) once
 * the dots are out of the view, or their pane is no longer the focused one.
 * Not on each scroll, as a bot that is writing keeps its chat scrolling.
 */
function CourierDotsMenuInView(props: {
  readonly dots: RefObject<HTMLElement | null>;
  readonly onGone: () => void;
}): ReactNode {
  const { dots, onGone } = props;
  const paneFocused = usePaneFocused();
  useEffect(() => {
    const element = dots.current;
    if (element === null) return;
    if (!paneFocused) {
      onGone();
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.at(-1)?.isIntersecting === false) onGone();
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [dots, onGone, paneFocused]);
  return null;
}

/**
 * An entry of a bubble's More: copying the bubble's text, with whether a copy
 * is still fetching what it carries and whether one just landed.
 */
export interface CourierBubbleMoreEntry {
  readonly kind: "copy-text";
  readonly copying: boolean;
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
          createBotThread(scope.taskId, scope.botChatId, anchor);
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
 * Copies the bubble's text, showing a spinner while the copy fetches what it
 * carries and a check once it has just landed, which a status beside it
 * announces.
 */
function CopyTextButton(props: {
  readonly entry: CourierBubbleMoreEntry;
}): ReactNode {
  return (
    <>
      <BubbleActionButton label="Copy text" onClick={props.entry.onCopy}>
        <CopyTextGlyph entry={props.entry} />
      </BubbleActionButton>
      <span className="sr-only" role="status">
        {props.entry.copied ? "Copied" : ""}
      </span>
    </>
  );
}

function CopyTextGlyph(props: {
  readonly entry: CourierBubbleMoreEntry;
}): ReactNode {
  if (props.entry.copying) {
    return (
      <AgentSpinningDots
        className="size-3.5"
        testId={undefined}
        variant={undefined}
      />
    );
  }
  return props.entry.copied ? (
    <Check className="size-3.5" aria-hidden />
  ) : (
    <Copy className="size-3.5" aria-hidden />
  );
}

/** A bubble action, sized by the line it is drawn in. */
export function BubbleActionButton(props: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const { size, tooltipBoundary } = useCourierActionLine();
  const dotsMenu = useCourierDotsMenu();
  const focusMenu = useCourierFocusMenu();
  if (dotsMenu !== null) {
    return (
      <DropdownMenuItem
        data-before-access={beforeAccessMark(props.label)}
        onSelect={() => {
          dotsMenu(props.onClick);
        }}
      >
        {props.children}
        {props.label}
      </DropdownMenuItem>
    );
  }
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
