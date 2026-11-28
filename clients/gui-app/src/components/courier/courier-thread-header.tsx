import { useEffect, type ReactNode } from "react";
import { Bell, BellOff, ChevronRight, MessagesSquare } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { TaskChatTabMascot } from "@/components/task-bots/bot-mascot";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useEpicStore } from "@/hooks/use-epic-store";
import { openThread } from "@/lib/bots-in-tasks/open-task-pane";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import {
  isThreadFollowed,
  useThreadReadStore,
} from "@/stores/task-bots/thread-read-store";

const NEW_THREAD_TITLE = "New thread";
const BOT_NAME_FALLBACK = "Bot";

interface ThreadHeaderFacts {
  readonly botChatId: string;
  readonly botName: string;
  readonly title: string;
  readonly updatedAt: number;
  readonly ownedByViewer: boolean;
}

/**
 * The line over a thread: its bot, which opens the bot's chat, the thread's
 * title, and whether the person follows it. While the thread is on screen
 * the person has seen it up to its newest change. Nothing for any other chat.
 */
export function CourierThreadHeader(props: {
  readonly taskId: string;
  readonly chatId: string;
  readonly visible: boolean;
}): ReactNode {
  const { taskId, chatId, visible } = props;
  const facts = useEpicStore(useShallow((s) => threadHeaderFacts(s, chatId)));
  const following = useThreadReadStore((state) =>
    facts === null
      ? false
      : isThreadFollowed(
          state,
          { id: chatId, updatedAt: facts.updatedAt },
          facts.ownedByViewer,
        ),
  );
  const setThreadFollowing = useThreadReadStore(
    (state) => state.setThreadFollowing,
  );
  const markThreadSeen = useThreadReadStore((state) => state.markThreadSeen);
  const updatedAt = facts?.updatedAt ?? null;
  useEffect(() => {
    if (!visible || updatedAt === null) return;
    markThreadSeen(chatId, updatedAt);
  }, [chatId, markThreadSeen, updatedAt, visible]);
  if (facts === null) return null;
  const followLabel = following
    ? "Following this thread"
    : "Follow this thread";
  return (
    <div
      data-testid="courier-thread-header"
      className="flex min-w-0 shrink-0 items-center gap-1.5 border-b border-border px-4 py-2 text-ui-sm"
    >
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={`Open ${facts.botName}`}
        onClick={() => {
          openThread(taskId, facts.botChatId);
        }}
      >
        <TaskChatTabMascot chatId={facts.botChatId} />
        {facts.botName}
      </Button>
      <ChevronRight
        className="size-3.5 shrink-0 text-muted-foreground"
        aria-hidden
      />
      <MessagesSquare
        className="size-3.5 shrink-0 text-muted-foreground"
        aria-hidden
      />
      <b className="min-w-0 flex-1 truncate font-semibold text-foreground">
        {facts.title.length === 0 ? NEW_THREAD_TITLE : facts.title}
      </b>
      <TooltipWrapper
        label={followLabel}
        side="bottom"
        sideOffset={undefined}
        align="end"
      >
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={followLabel}
          aria-pressed={following}
          data-testid="courier-thread-follow"
          onClick={() => {
            setThreadFollowing(chatId, !following);
          }}
        >
          {following ? (
            <Bell className="size-4" aria-hidden />
          ) : (
            <BellOff className="size-4" aria-hidden />
          )}
        </Button>
      </TooltipWrapper>
    </div>
  );
}

function threadHeaderFacts(
  s: OpenEpicState,
  chatId: string,
): ThreadHeaderFacts | null {
  const chats = s.chats.byId;
  if (!Object.hasOwn(chats, chatId)) return null;
  const chat = chats[chatId];
  const botChatId = chat.threadOf;
  if (botChatId === undefined) return null;
  const botTitle = Object.hasOwn(chats, botChatId)
    ? chats[botChatId].title
    : "";
  return {
    botChatId,
    botName: botTitle.length === 0 ? BOT_NAME_FALLBACK : botTitle,
    title: chat.title,
    updatedAt: chat.updatedAt,
    ownedByViewer: chat.ownedByViewer,
  };
}
