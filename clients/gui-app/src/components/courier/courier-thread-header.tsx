import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { useShallow } from "zustand/react/shallow";
import { useThreadAnchorText } from "@/components/courier/use-thread-anchor-text";
import {
  CourierThreadEye,
  THREAD_HEADER_CONTAINER,
} from "@/components/courier/courier-detailed-view-toggle";
import {
  hasThreadHeader,
  type TileChatOwner,
} from "@/components/courier/use-courier-chat";
import { TaskChatTabMascot } from "@/components/task-bots/bot-mascot";
import { Button } from "@/components/ui/button";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  openInBotsPaneOnLeft,
  taskChatTileRef,
} from "@/lib/bots-in-tasks/open-task-pane";
import { displayTitle } from "@/lib/display-title";
import { cn } from "@/lib/utils";
import { threadDisplayTitle } from "@/lib/bots-in-tasks/start-thread";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

const BOT_NAME_FALLBACK = "Bot";

interface ThreadHeaderFacts {
  readonly botChatId: string;
  readonly botName: string;
  readonly botHostId: string | null;
  readonly title: string;
  readonly anchorMessageId: string | null;
}

/**
 * The line over a thread: its bot, which opens the bot's chat, the thread's
 * title, and at its right end the thread's Detailed view eye, where the
 * thread offers it. Nothing for any other chat.
 */
export function CourierThreadHeader(props: {
  readonly taskId: string;
  readonly chatId: string;
  /** The host the thread's tab is bound to. */
  readonly sessionHostId: string;
  /** Whose chat the tile shows: a record of anyone else's is another chat. */
  readonly owner: TileChatOwner;
  readonly hasMessages: boolean;
}): ReactNode {
  const { taskId, chatId, sessionHostId, owner } = props;
  const facts = useEpicStore(
    useShallow((s) => threadHeaderFacts(s, chatId, sessionHostId, owner)),
  );
  const anchorText = useThreadAnchorText({
    taskId,
    botChatId: facts?.botChatId ?? chatId,
    botHostId: facts?.botHostId ?? null,
    anchorMessageId: facts?.anchorMessageId ?? null,
  });
  if (facts === null) return null;
  return (
    <div
      data-testid="courier-thread-header"
      // On touch its buttons, 28px tall, get a finger-sized hit area.
      data-mobile-shell-touch-scope=""
      className={cn(
        THREAD_HEADER_CONTAINER,
        "flex min-w-0 shrink-0 items-center gap-1.5 border-b border-border px-4 py-2 text-ui-sm",
      )}
    >
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={`Open ${facts.botName}`}
        // `shrink` undoes the button's own `shrink-0` and the cap leaves the
        // thread's title room, so a long bot name truncates rather than
        // pushing the eye out of the row.
        className="min-w-0 max-w-1/2 shrink"
        onClick={() => {
          openBotChat(taskId, facts.botChatId);
        }}
      >
        <TaskChatTabMascot chatId={facts.botChatId} />
        <span className="truncate">{facts.botName}</span>
      </Button>
      <ChevronRight
        className="size-3.5 shrink-0 text-muted-foreground"
        aria-hidden
      />
      <ThreadMark className="size-3.5" />
      {/* The title keeps a floor, so on a phone the wider Detailed view pill
       * takes its room from the bot's name, which truncates further. */}
      <b className="min-w-16 flex-1 truncate font-semibold text-foreground">
        {threadDisplayTitle(facts.title, anchorText)}
      </b>
      <CourierThreadEye chatId={chatId} hasMessages={props.hasMessages} />
    </div>
  );
}

/**
 * Brings the bot's own chat back as its tab in the task's bots pane, which
 * opens on the left when the task has none.
 */
function openBotChat(taskId: string, botChatId: string): void {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return;
  const chats = handle.store.getState().chats.byId;
  if (!Object.hasOwn(chats, botChatId)) return;
  const bot = chats[botChatId];
  openInBotsPaneOnLeft(
    taskId,
    taskChatTileRef({
      taskId,
      chatId: bot.id,
      name: displayTitle(bot.title, "bot"),
      ownerHostId: bot.hostId,
      ownerUserId: bot.userId,
      sessionHostId: handle.hostId,
    }),
  );
}

function threadHeaderFacts(
  s: OpenEpicState,
  chatId: string,
  sessionHostId: string,
  owner: TileChatOwner,
): ThreadHeaderFacts | null {
  if (!hasThreadHeader(s, chatId, owner)) return null;
  const chats = s.chats.byId;
  const chat = chats[chatId];
  const botChatId = chat.threadOf;
  if (botChatId === undefined) return null;
  const bot = Object.hasOwn(chats, botChatId) ? chats[botChatId] : null;
  return {
    botChatId,
    botName:
      bot === null || bot.title.length === 0 ? BOT_NAME_FALLBACK : bot.title,
    botHostId: bot?.hostId ?? sessionHostId,
    title: chat.title,
    anchorMessageId: chat.anchorMessageId ?? null,
  };
}
