import type { ReactNode } from "react";
import {
  Bell,
  ChevronRight,
  Eye,
  MessagesSquare,
  MoreHorizontal,
  X,
} from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useThreadAnchorText } from "@/components/courier/use-thread-anchor-text";
import { TaskChatTabMascot } from "@/components/task-bots/bot-mascot";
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
  closeTaskTile,
  openInBotsPaneOnLeft,
  taskChatTileRef,
} from "@/lib/bots-in-tasks/open-task-pane";
import { displayTitle } from "@/lib/display-title";
import { threadDisplayTitle } from "@/lib/bots-in-tasks/start-thread";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import {
  setCourierDetailedView,
  useCourierDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import {
  isThreadFollowed,
  useThreadReadStore,
} from "@/stores/task-bots/thread-read-store";

const BOT_NAME_FALLBACK = "Bot";

interface ThreadHeaderFacts {
  readonly botChatId: string;
  readonly botName: string;
  readonly botHostId: string | null;
  readonly title: string;
  readonly anchorMessageId: string | null;
  readonly updatedAt: number;
  readonly ownedByViewer: boolean;
}

/** The thread's tab, which its menu closes. */
export interface CourierThreadTile {
  readonly tabId: string;
  readonly instanceId: string;
}

/**
 * The line over a thread: its bot, which opens the bot's chat, and the
 * thread's title; once the thread has a first message, whether the person
 * follows it and its menu. Nothing for any other chat.
 */
export function CourierThreadHeader(props: {
  readonly taskId: string;
  readonly chatId: string;
  /** The host the thread's tab is bound to. */
  readonly sessionHostId: string;
  readonly hasMessages: boolean;
  readonly tile: CourierThreadTile;
}): ReactNode {
  const { taskId, chatId, sessionHostId } = props;
  const facts = useEpicStore(
    useShallow((s) => threadHeaderFacts(s, chatId, sessionHostId)),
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
      className="flex min-w-0 shrink-0 items-center gap-1.5 border-b border-border px-4 py-2 text-ui-sm"
    >
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={`Open ${facts.botName}`}
        // `shrink` undoes the button's own `shrink-0` and the cap leaves the
        // thread's title room, so a long bot name truncates rather than
        // pushing Follow and the menu out of the row.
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
      <MessagesSquare
        className="size-3.5 shrink-0 text-muted-foreground"
        aria-hidden
      />
      <b className="min-w-0 flex-1 truncate font-semibold text-foreground">
        {threadDisplayTitle(facts.title, anchorText)}
      </b>
      {props.hasMessages ? (
        <>
          <ThreadFollowToggle chatId={chatId} facts={facts} />
          <ThreadMenu taskId={taskId} chatId={chatId} tile={props.tile} />
        </>
      ) : null}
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

function ThreadFollowToggle(props: {
  readonly chatId: string;
  readonly facts: ThreadHeaderFacts;
}): ReactNode {
  const { chatId, facts } = props;
  const following = useThreadReadStore((state) =>
    isThreadFollowed(
      state,
      { id: chatId, updatedAt: facts.updatedAt },
      facts.ownedByViewer,
    ),
  );
  const setThreadFollowing = useThreadReadStore(
    (state) => state.setThreadFollowing,
  );
  const followLabel = following
    ? "Following this thread"
    : "Follow this thread";
  return (
    <TooltipWrapper
      label={following ? "Stop following" : "Follow"}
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
        <Bell className="size-4" aria-hidden />
      </Button>
    </TooltipWrapper>
  );
}

function ThreadMenu(props: {
  readonly taskId: string;
  readonly chatId: string;
  readonly tile: CourierThreadTile;
}): ReactNode {
  const { taskId, chatId, tile } = props;
  const detailed = useCourierDetailedView(chatId);
  return (
    <DropdownMenu>
      <TooltipWrapper
        label="More"
        side="bottom"
        sideOffset={undefined}
        align="end"
      >
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="More"
            data-testid="courier-thread-more"
          >
            <MoreHorizontal className="size-4" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
      </TooltipWrapper>
      <DropdownMenuContent align="end">
        <DropdownMenuItem
          onSelect={() => {
            setCourierDetailedView(chatId, !detailed);
          }}
        >
          <Eye aria-hidden />
          {detailed ? "Leave detailed view" : "Detailed view"}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            closeTaskTile(taskId, tile.tabId, tile.instanceId);
          }}
        >
          <X aria-hidden />
          Close this thread
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function threadHeaderFacts(
  s: OpenEpicState,
  chatId: string,
  sessionHostId: string,
): ThreadHeaderFacts | null {
  const chats = s.chats.byId;
  if (!Object.hasOwn(chats, chatId)) return null;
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
    updatedAt: chat.updatedAt,
    ownedByViewer: chat.ownedByViewer,
  };
}
