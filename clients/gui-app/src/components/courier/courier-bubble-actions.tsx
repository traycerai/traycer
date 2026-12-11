import type { ReactNode } from "react";
import {
  Check,
  Copy,
  MessageSquarePlus,
  MessagesSquare,
  MoreHorizontal,
  Reply,
} from "lucide-react";
import type { CourierChatScope } from "@/components/courier/courier-chat-scope";
import type { CourierBubbleTime } from "@/components/courier/courier-thread-marks";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  createBotThread,
  viewersThreadAt,
  type BotThreadAnchor,
} from "@/lib/bots-in-tasks/start-thread";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { cn } from "@/lib/utils";
import { focusIntroComposer } from "@/components/task-bots/intro-choices";
import {
  setCourierReply,
  type CourierQuotedMessage,
} from "@/stores/courier/courier-reply-store";
import { CourierReactionPicker } from "@/components/courier/courier-reaction-marks";
import type { CourierReactionEmoji } from "@/components/courier/courier-reactions";

/** The person's reaction on a bot's bubble, as its line offers it. */
export interface CourierBubbleReaction {
  readonly current: CourierReactionEmoji | null;
  readonly onPick: (emoji: CourierReactionEmoji | null) => void;
}

/** What the line under a bubble shows only while it is hovered or holds focus. */
const HOVER_REVEAL =
  "opacity-0 transition-opacity group-hover/courier-bubble:opacity-100 group-focus-within/courier-bubble:opacity-100";

/** Shown while its bubble is hovered or holds focus or one of its menus is open. */
const OPEN_ON_POINT =
  "pointer-events-none opacity-0 transition-opacity group-hover/courier-bubble:pointer-events-auto group-hover/courier-bubble:opacity-100 group-focus-within/courier-bubble:pointer-events-auto group-focus-within/courier-bubble:opacity-100 has-data-[state=open]:pointer-events-auto has-data-[state=open]:opacity-100";

/** A phone's line at a finger's height while its bubble holds focus or one of its menus is open. */
const GROW_ON_TAP =
  "group-focus-within/courier-bubble:h-8 has-data-[state=open]:h-8";

/**
 * No room while its bubble holds no focus and none of its menus is open. Its
 * buttons stay in the tab order, so tabbing into one opens it.
 */
const OPEN_ON_TAP = cn(
  "h-0 overflow-hidden group-focus-within/courier-bubble:mt-0.5 group-focus-within/courier-bubble:overflow-visible has-data-[state=open]:mt-0.5 has-data-[state=open]:overflow-visible",
  GROW_ON_TAP,
);

const LINE =
  "flex max-w-full min-w-0 shrink-0 items-center gap-2 px-1 text-ui-xs text-muted-foreground tabular-nums";

/**
 * A line's room at rest: the time 8px under its bubble, and the actions,
 * taller than the time, reaching into the gap around it.
 */
const AT_REST_ROOM = "mt-2 h-4.5";

/**
 * The line under a bubble, inside the `group/courier-bubble` element that
 * holds both: its time and its actions, beside each other on the bubble's
 * side. The time shows while `time.shown`, the actions while `actionsShown`,
 * and both while the bubble is hovered or holds focus or one of its menus is
 * open.
 *
 * Only a line that shows something at rest takes room under its bubble. Any
 * other opens over the gap below the bubble, on a band of the chat's own
 * ground as wide as the column that hides whatever the next item puts there,
 * so nothing moves on hover and nothing covers the message; the row that ends
 * on it keeps that gap as tall as the line. On a phone it opens on a tap
 * instead, in place, growing its row while it is open.
 */
export function CourierBubbleLine(props: {
  readonly side: "bot" | "person";
  readonly time: CourierBubbleTime | null;
  readonly actions: ReactNode;
  readonly actionsShown: boolean;
}): ReactNode {
  const phone = useIsMobileViewport();
  const atRest = props.actionsShown || props.time?.shown === true;
  if (phone && !atRest && props.actions === null) return null;
  const person = props.side === "person";
  const content = (
    <CourierBubbleLineContent
      time={props.time}
      actions={props.actions}
      actionsShown={props.actionsShown}
    />
  );
  if (atRest || phone) {
    return (
      <div
        data-testid="courier-bubble-line"
        // On touch its 32px actions get a finger-sized hit area.
        data-mobile-shell-touch-scope=""
        className={cn(
          LINE,
          person ? "flex-row-reverse self-end" : "self-start",
          inFlowLineRoom({
            atRest,
            fingerSized: phone && props.actions !== null,
            actionsShown: props.actionsShown,
          }),
        )}
      >
        {content}
      </div>
    );
  }
  return (
    <div className="relative h-0 w-full">
      <div
        data-testid="courier-bubble-line"
        // On touch its 32px actions get a finger-sized hit area.
        data-mobile-shell-touch-scope=""
        className={cn(
          LINE,
          // Its time takes the in-flow line's place; the band reaches a
          // little lower, over the descenders of a line of text below it.
          "absolute inset-x-0 top-0 z-10 h-7.5 bg-background py-1",
          person && "flex-row-reverse",
          OPEN_ON_POINT,
        )}
      >
        {content}
      </div>
    </div>
  );
}

/**
 * The room an in-flow line takes: none on a phone until it opens, else the
 * time's height, and a phone's actions are a finger's size, so its line takes
 * their height while they show.
 */
function inFlowLineRoom(input: {
  readonly atRest: boolean;
  readonly fingerSized: boolean;
  readonly actionsShown: boolean;
}): string {
  if (!input.atRest) return OPEN_ON_TAP;
  if (!input.fingerSized) return AT_REST_ROOM;
  return input.actionsShown ? "mt-0.5 h-8" : cn(AT_REST_ROOM, GROW_ON_TAP);
}

function CourierBubbleLineContent(props: {
  readonly time: CourierBubbleTime | null;
  readonly actions: ReactNode;
  readonly actionsShown: boolean;
}): ReactNode {
  const { time, actions } = props;
  return (
    <>
      {time === null ? null : (
        <span className={cn("shrink-0", time.shown ? null : HOVER_REVEAL)}>
          {time.label}
        </span>
      )}
      {actions === null ? null : (
        <div
          data-testid="courier-bubble-actions"
          className={cn(
            "flex items-center gap-0.5",
            props.actionsShown ? null : OPEN_ON_POINT,
          )}
        >
          {actions}
        </div>
      )}
    </>
  );
}

const COPIED_RESET_MS = 1600;

function reportCopyError(): void {
  reportableErrorToast("Couldn't copy to clipboard.", undefined, {
    title: "Could not copy to clipboard",
    message: null,
    code: null,
    source: "Clipboard",
  });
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

/** The More entry that copies `text` as plain text. */
export function useCopyTextEntry(text: string): CourierBubbleMoreEntry {
  const { copied, copy } = useClipboardCopy({
    resetMs: COPIED_RESET_MS,
    onSuccess: null,
    onError: reportCopyError,
  });
  return {
    kind: "copy-text",
    copied,
    onCopy: () => {
      copy(text);
    },
  };
}

/**
 * The actions on a bubble, the bot's or the person's, for the line under it:
 * reply with a quote that names `author` and carries `quoted`, so the reply's
 * quote leads back to this bubble, start a thread from it or open the one it
 * has, and the entries of its More.
 */
export function CourierBubbleActions(props: {
  readonly scope: CourierChatScope;
  readonly author: string;
  readonly anchor: BotThreadAnchor;
  readonly quoted: CourierQuotedMessage;
  readonly more: ReadonlyArray<CourierBubbleMoreEntry>;
  /**
   * React, on a bot's bubble the person may react to: the reaction they left
   * and how to pick or take one back. `null` on the person's own bubbles and
   * where they may not write.
   */
  readonly reaction: CourierBubbleReaction | null;
}): ReactNode {
  const { scope, anchor } = props;
  const size = useIsMobileViewport() ? "icon" : "icon-xs";
  const hasThread = useEpicStore(
    (s) =>
      viewersThreadAt(s.chats.byId, scope.botChatId, anchor.messageId) !== null,
  );
  return (
    <>
      <BubbleActionButton
        label="Reply"
        size={size}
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
      {scope.canCreateThread ? (
        <BubbleActionButton
          label={hasThread ? "Open thread" : "Create thread"}
          size={size}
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
      {props.reaction === null ? null : (
        <CourierReactionPicker
          current={props.reaction.current}
          onPick={props.reaction.onPick}
        />
      )}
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
  const size = useIsMobileViewport() ? "icon" : "icon-xs";
  if (props.entries.length === 0) return null;
  const alone =
    props.entries.length === 1 ? soleEntryButton(props.entries[0], size) : null;
  if (alone !== null) return alone;
  return (
    <DropdownMenu>
      <TooltipWrapper
        label="More"
        side="top"
        sideOffset={undefined}
        align={undefined}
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
  switch (props.entry.kind) {
    case "copy-text":
      return (
        <DropdownMenuItem onSelect={props.entry.onCopy}>
          Copy text
        </DropdownMenuItem>
      );
  }
}

/** The button an entry is drawn as when it is More's only one. */
function soleEntryButton(
  entry: CourierBubbleMoreEntry,
  size: "icon" | "icon-xs",
): ReactNode {
  switch (entry.kind) {
    case "copy-text":
      return <CopyTextButton entry={entry} size={size} />;
  }
}

/**
 * Copies the bubble's text, showing a check while the copy has just landed,
 * which a status beside it announces.
 */
function CopyTextButton(props: {
  readonly entry: CourierBubbleMoreEntry;
  readonly size: "icon" | "icon-xs";
}): ReactNode {
  return (
    <>
      <BubbleActionButton
        label="Copy text"
        size={props.size}
        onClick={props.entry.onCopy}
      >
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

function BubbleActionButton(props: {
  readonly label: string;
  readonly size: "icon" | "icon-xs";
  readonly onClick: () => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <TooltipWrapper
      label={props.label}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <Button
        type="button"
        variant="ghost"
        size={props.size}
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
