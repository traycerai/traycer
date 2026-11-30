import type { ReactNode } from "react";
import { MessagesSquare, MoreHorizontal, Reply } from "lucide-react";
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
import { setCourierReply } from "@/stores/courier/courier-reply-store";

const COPIED_RESET_MS = 1600;

function reportCopyError(): void {
  reportableErrorToast("Couldn't copy to clipboard.", undefined, {
    title: "Could not copy to clipboard",
    message: null,
    code: null,
    source: "Clipboard",
  });
}

/** What the line under a bubble shows only while it is hovered or holds focus. */
const HOVER_REVEAL =
  "opacity-0 transition-opacity group-hover/courier-bubble:opacity-100 group-focus-within/courier-bubble:opacity-100";

/**
 * The line under a bubble, inside the `group/courier-bubble` element that
 * holds both: its time and its actions, beside each other on the bubble's
 * side. Its height is kept whether or not anything in it shows, so nothing
 * moves on hover and nothing covers the message. The time shows while
 * `time.shown`, the actions while `actionsShown`, and both while the bubble is
 * hovered or holds focus or one of its menus is open.
 */
export function CourierBubbleLine(props: {
  readonly side: "bot" | "person";
  readonly time: CourierBubbleTime | null;
  readonly actions: ReactNode;
  readonly actionsShown: boolean;
}): ReactNode {
  const { time, actions } = props;
  // A phone's actions are a finger's size, and the line keeps their height.
  const phone = useIsMobileViewport();
  return (
    <div
      data-testid="courier-bubble-line"
      className={cn(
        "mt-0.5 flex max-w-full min-w-0 shrink-0 items-center gap-1.5 px-1 text-ui-xs text-muted-foreground tabular-nums",
        phone && actions !== null ? "h-8" : "h-6",
        props.side === "person" ? "flex-row-reverse self-end" : "self-start",
      )}
    >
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
            props.actionsShown
              ? null
              : "pointer-events-none opacity-0 transition-opacity group-hover/courier-bubble:pointer-events-auto group-hover/courier-bubble:opacity-100 group-focus-within/courier-bubble:pointer-events-auto group-focus-within/courier-bubble:opacity-100 has-data-[state=open]:pointer-events-auto has-data-[state=open]:opacity-100",
          )}
        >
          {actions}
        </div>
      )}
    </div>
  );
}

/**
 * The actions on a bubble, the bot's or the person's, for the line under it:
 * reply with a quote that names `author`, start a thread from it or open the
 * one it has, and More: `moreItems`, or copying its text when that is `null`.
 */
export function CourierBubbleActions(props: {
  readonly scope: CourierChatScope;
  readonly author: string;
  readonly anchor: BotThreadAnchor;
  readonly moreItems: ReactNode;
}): ReactNode {
  const { scope, anchor } = props;
  const size = useIsMobileViewport() ? "icon" : "icon-xs";
  const { copy } = useClipboardCopy({
    resetMs: COPIED_RESET_MS,
    onSuccess: null,
    onError: reportCopyError,
  });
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
            { author: props.author, text: anchor.text },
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
          <MessagesSquare className="size-3.5" aria-hidden />
        </BubbleActionButton>
      ) : null}
      <CourierBubbleMore
        items={
          props.moreItems ?? (
            <DropdownMenuItem
              onSelect={() => {
                copy(anchor.text);
              }}
            >
              Copy text
            </DropdownMenuItem>
          )
        }
      />
    </>
  );
}

/**
 * A bubble's More menu on its own. It is all a person's bubble offers while
 * the host has not accepted it: a reply's quote and a thread both point at a
 * message in the conversation, and until it is accepted the message may never
 * be there.
 */
export function CourierBubbleMore(props: {
  readonly items: ReactNode;
}): ReactNode {
  const size = useIsMobileViewport() ? "icon" : "icon-xs";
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
      <DropdownMenuContent align="start">{props.items}</DropdownMenuContent>
    </DropdownMenu>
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
