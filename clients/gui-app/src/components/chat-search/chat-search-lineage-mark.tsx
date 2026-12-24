import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import type {
  ChatSearchChatMark,
  ChatSearchChatMatch,
  ChatSearchMessageMatch,
} from "@traycer/protocol/host/chat-search/schemas";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { OpenTaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { WorkerMark } from "@/components/task-bots/worker-mark";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { chatSearchLineageLabel } from "@/lib/chat-search/chat-search-results";
import { displayTitle } from "@/lib/display-title";

/**
 * What a match's chat is, before its title: a bot's mascot, or the bot a
 * thread is of and then the thread mark, with the bot's name on hover. The
 * match says so itself, so the mark needs no open task; for a match that does
 * not, the chat's own record decides where its task is open in this window.
 */
export function ChatSearchLineageMark(props: {
  readonly match: ChatSearchChatMatch | ChatSearchMessageMatch;
}): ReactNode {
  const { match } = props;
  const { mark } = match;
  switch (mark?.chatKind) {
    case "bot":
      if (mark.bot === null) break;
      return <LineageBot bot={mark.bot} taskId={match.epicId} />;
    case "thread":
      if (mark.bot === null) return <ThreadMark className="size-3.5" />;
      return (
        <span className="inline-flex shrink-0 items-center gap-0.5">
          <TooltipWrapper
            label={displayTitle(mark.bot.title, "bot")}
            side="top"
            sideOffset={undefined}
            align={undefined}
          >
            <span className="inline-flex">
              <LineageBot bot={mark.bot} taskId={match.epicId} />
            </span>
          </TooltipWrapper>
          <ChevronRight
            aria-hidden
            className="size-3 shrink-0 text-muted-foreground"
          />
          <ThreadMark className="size-3.5" />
          <span className="sr-only">{chatSearchLineageLabel(mark)}</span>
        </span>
      );
    case "agent":
      return <WorkerMark className="size-3.5" />;
    case undefined:
      break;
  }
  return (
    <OpenTaskChatMark
      epicId={match.epicId}
      chat={{
        chatId: match.chatId,
        ownerUserId: match.ownerUserId.length > 0 ? match.ownerUserId : null,
        hostId: null,
      }}
      className="size-3.5"
      mascotSize={14}
      fallback={null}
    />
  );
}

function LineageBot(props: {
  readonly bot: NonNullable<ChatSearchChatMark["bot"]>;
  readonly taskId: string;
}): ReactNode {
  return (
    <BotMascot
      chatId={props.bot.chatId}
      appearance={props.bot.appearance}
      taskId={props.taskId}
      size={14}
    />
  );
}
