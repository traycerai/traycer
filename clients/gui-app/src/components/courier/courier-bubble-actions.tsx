import type { ReactNode } from "react";
import { MessagesSquare, MoreHorizontal, Reply } from "lucide-react";
import type { CourierChatScope } from "@/components/courier/courier-chat-scope";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import {
  createBotThread,
  type BotThreadAnchor,
} from "@/lib/bots-in-tasks/start-thread";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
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

/**
 * The actions on a bot's bubble, on its top right edge while the bubble is
 * hovered or holds focus, as a click or tap on it gives it: reply with a
 * quote, open a thread from it, and copy its text.
 *
 * The bar rises no higher than the 8px every bubble has above it inside its
 * own timeline row (`CourierTimelineRow`), because the row clips what is
 * outside its box. On a bubble narrower than the bar it starts at the bubble's
 * left edge and runs past its right one, for the same reason.
 */
export function CourierBubbleActions(props: {
  readonly scope: CourierChatScope;
  readonly anchor: BotThreadAnchor;
}): ReactNode {
  const { scope, anchor } = props;
  const { copy } = useClipboardCopy({
    resetMs: COPIED_RESET_MS,
    onSuccess: null,
    onError: reportCopyError,
  });
  return (
    <div className="pointer-events-none absolute -top-2 right-2 left-0 z-10 flex justify-end-safe">
      <div
        data-testid="courier-bubble-actions"
        className="pointer-events-none flex items-center gap-0.5 rounded-md border border-border/60 bg-background p-0.5 opacity-0 shadow-sm transition-opacity group-hover/courier-bubble:pointer-events-auto group-hover/courier-bubble:opacity-100 group-focus-within/courier-bubble:pointer-events-auto group-focus-within/courier-bubble:opacity-100 has-data-[state=open]:pointer-events-auto has-data-[state=open]:opacity-100"
      >
        <BubbleActionButton
          label="Reply"
          onClick={() => {
            setCourierReply(
              { hostId: scope.hostId, chatId: scope.chatId },
              { author: scope.botName, text: anchor.text },
            );
          }}
        >
          <Reply className="size-3.5" aria-hidden />
        </BubbleActionButton>
        {scope.canCreateThread ? (
          <BubbleActionButton
            label="Create thread"
            onClick={() => {
              createBotThread(scope.taskId, scope.botChatId, anchor);
            }}
          >
            <MessagesSquare className="size-3.5" aria-hidden />
          </BubbleActionButton>
        ) : null}
        <DropdownMenu>
          <TooltipWrapper
            label="More"
            side="top"
            sideOffset={undefined}
            align={undefined}
          >
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="More"
              >
                <MoreHorizontal className="size-3.5" aria-hidden />
              </Button>
            </DropdownMenuTrigger>
          </TooltipWrapper>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              onSelect={() => {
                copy(anchor.text);
              }}
            >
              Copy text
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

function BubbleActionButton(props: {
  readonly label: string;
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
        size="icon-sm"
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
