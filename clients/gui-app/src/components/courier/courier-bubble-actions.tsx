import {
  useCallback,
  useEffect,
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
import { CourierCapsule } from "@/components/courier/courier-capsule";
import { CourierFocusMenuItem } from "@/components/courier/courier-focus-menu";
import {
  beforeAccessMark,
  useCourierFocusMenu,
} from "@/components/courier/use-courier-focus-menu";
import { useCourierSiblingThreads } from "@/components/courier/courier-sibling-threads";
import { useOpenAfterMenu } from "@/components/chat/segments/use-open-after-menu";
import {
  CourierDotsMenuContext,
  useCourierActionPlacement,
  useCourierActionPopup,
  useCourierDotsMenu,
} from "@/components/courier/use-courier-action-room";
import { useCopyTextEntry } from "@/components/courier/use-copy-text-entry";
import {
  useCourierActionLine,
  useCourierTouchLine,
  actionTabIndex,
  ownHitArea,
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
import { ThreadGlyph } from "@/components/task-bots/thread-glyph";
import { useEpicStore } from "@/hooks/use-epic-store";
import { focusIntroComposer } from "@/components/task-bots/intro-choices";
import {
  setCourierReply,
  type CourierQuotedMessage,
} from "@/stores/courier/courier-reply-store";

const PLACEMENT = {
  above: "top",
  below: "bottom",
  beside: "side",
  dots: "side",
} as const;

/**
 * Touch keeps its dock. With a pointer only the side placement collapses
 * the actions into a menu when the reading column leaves too little room.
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
  const position = useCourierActionPlacement();
  if (props.actions === null) return null;
  const dots = !touch && position === "dots";
  return (
    <CourierCapsule
      align={props.align}
      bubble={props.bubble}
      placement={touch ? "touch" : PLACEMENT[position]}
      dots={dots}
    >
      {dots ? (
        <CourierActionDots>{props.actions}</CourierActionDots>
      ) : (
        props.actions
      )}
    </CourierCapsule>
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
  if (props.entries.length === 0) return null;
  const alone =
    props.entries.length === 1 ? soleEntryButton(props.entries[0]) : null;
  if (alone !== null) return alone;
  return <MoreMenu entries={props.entries} />;
}

function MoreMenu(props: {
  readonly entries: ReadonlyArray<CourierBubbleMoreEntry>;
}): ReactNode {
  const { size, tooltipBoundary } = useCourierActionLine();
  const [open, setOpen] = useCourierActionPopup(size);
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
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
