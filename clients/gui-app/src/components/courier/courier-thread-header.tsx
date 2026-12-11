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
import { BOT_CONNECTION_COPY } from "@/components/task-bots/bot-connections-copy";
import { ExternalProviderMark } from "@/components/task-bots/external-provider-mark";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { knownChatAuthorityMismatch } from "@/components/task-bots/chat-authority";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useOpenLink } from "@/lib/links/open-link";
import {
  readChatTitleOwner,
  useChatTitleOwner,
} from "@/lib/chats/chat-open-expectations";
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
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { ExternalThreadOrigin } from "@traycer/protocol/host/epic/chat-records";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import {
  isThreadFollowed,
  useThreadReadStore,
} from "@/stores/task-bots/thread-read-store";

const BOT_NAME_FALLBACK = "Bot";

interface ThreadHeaderFacts {
  readonly botChatId: string;
  readonly botName: string;
  readonly botHostId: string | null;
  readonly botAvailable: boolean;
  readonly botAppearance: ChatAppearance | null;
  readonly title: string;
  readonly isTitleEditedByUser: boolean;
  readonly anchorMessageId: string | null;
  readonly updatedAt: number;
  readonly ownedByViewer: boolean;
  readonly external: ExternalThreadOrigin | null;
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
  readonly ownerUserId?: string | undefined;
  readonly hasMessages: boolean;
  readonly tile: CourierThreadTile;
}): ReactNode {
  const { taskId, chatId, sessionHostId } = props;
  const titleOwner = useChatTitleOwner(
    { epicId: taskId, chatId, hostId: sessionHostId },
    props.tile.instanceId,
    props.ownerUserId,
  );
  const facts = useEpicStore(
    useShallow((s) => threadHeaderFacts(s, chatId, sessionHostId, titleOwner)),
  );
  const anchorText = useThreadAnchorText({
    taskId,
    botChatId: facts?.botChatId ?? chatId,
    botHostId: facts?.botHostId ?? null,
    anchorMessageId: facts?.anchorMessageId ?? null,
  });
  if (facts === null) return null;
  const vendorUrl = facts.external?.url ?? null;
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
        disabled={!facts.botAvailable}
        // `shrink` undoes the button's own `shrink-0` and the cap leaves the
        // thread's title room, so a long bot name truncates rather than
        // pushing Follow and the menu out of the row.
        className="min-w-0 max-w-1/2 shrink"
        onClick={() => {
          openBotChat({
            taskId,
            threadChatId: chatId,
            botChatId: facts.botChatId,
            sessionHostId,
            instanceId: props.tile.instanceId,
            taggedOwnerId: props.ownerUserId ?? null,
          });
        }}
      >
        {facts.botAvailable ? (
          <BotMascot
            chatId={facts.botChatId}
            appearance={facts.botAppearance}
          />
        ) : (
          <MessagesSquare className="size-3.5" aria-hidden />
        )}
        <span className="truncate">{facts.botName}</span>
      </Button>
      <ChevronRight
        className="size-3.5 shrink-0 text-muted-foreground"
        aria-hidden
      />
      <ThreadTitle
        facts={facts}
        anchorText={anchorText}
        vendorUrl={vendorUrl}
      />
      {props.hasMessages ? (
        <>
          <ThreadFollowToggle chatId={chatId} facts={facts} />
          <ThreadMenu taskId={taskId} chatId={chatId} tile={props.tile} />
        </>
      ) : null}
    </div>
  );
}

function ThreadTitle(props: {
  readonly facts: ThreadHeaderFacts;
  readonly anchorText: string | null;
  readonly vendorUrl: string | null;
}): ReactNode {
  const { facts, anchorText, vendorUrl } = props;
  return (
    <>
      {facts.external === null ? (
        <MessagesSquare
          className="size-3.5 shrink-0 text-muted-foreground"
          aria-hidden
        />
      ) : (
        <ExternalProviderMark provider={facts.external.provider} />
      )}
      <b className="min-w-0 flex-1 truncate font-semibold text-foreground">
        {threadDisplayTitle(
          facts.isTitleEditedByUser
            ? facts.title
            : facts.external?.title.trim() || facts.title,
          anchorText,
        )}
      </b>
      {vendorUrl !== null && facts.external !== null ? (
        <ExternalThreadLink
          provider={facts.external.provider}
          url={vendorUrl}
        />
      ) : null}
    </>
  );
}

function ExternalThreadLink(props: {
  readonly provider: string;
  readonly url: string;
}): ReactNode {
  const openLink = useOpenLink();
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="min-w-0 max-w-1/3 shrink"
      onClick={() => void openLink(props.url, "app", null)}
    >
      <span className="truncate">
        {BOT_CONNECTION_COPY.openIn(connectorProviderLabel(props.provider))}
      </span>
    </Button>
  );
}

/**
 * Brings the bot's own chat back as its tab in the task's bots pane, which
 * opens on the left when the task has none.
 */
function openBotChat(input: {
  readonly taskId: string;
  readonly threadChatId: string;
  readonly botChatId: string;
  readonly sessionHostId: string;
  readonly instanceId: string;
  readonly taggedOwnerId: string | null;
}): void {
  const { taskId, threadChatId, botChatId, sessionHostId } = input;
  const address = {
    epicId: taskId,
    chatId: threadChatId,
    hostId: sessionHostId,
  };
  const { ownerUserId: ownerId, withheld } = readChatTitleOwner(
    address,
    input.instanceId,
    input.taggedOwnerId ?? undefined,
  );
  if (withheld) return;
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return;
  const chats = handle.store.getState().chats.byId;
  if (!Object.hasOwn(chats, threadChatId) || !Object.hasOwn(chats, botChatId))
    return;
  const thread = chats[threadChatId];
  const bot = chats[botChatId];
  if (
    thread.threadOf !== botChatId ||
    (thread.hostId !== null && thread.hostId !== sessionHostId) ||
    (ownerId !== null && thread.userId !== null && ownerId !== thread.userId) ||
    knownChatAuthorityMismatch(thread, bot)
  )
    return;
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

function threadFactsMatchTile(
  chat: ChatProjection,
  sessionHostId: string,
  titleOwner: {
    readonly ownerUserId: string | null;
    readonly withheld: boolean;
  },
): boolean {
  return (
    !titleOwner.withheld &&
    (chat.hostId === null || chat.hostId === sessionHostId) &&
    (titleOwner.ownerUserId === null ||
      chat.userId === null ||
      titleOwner.ownerUserId === chat.userId)
  );
}

function threadExternalFacts(
  chat: ChatProjection,
  sessionHostId: string,
  ownerUserId: string | null,
): ExternalThreadOrigin | null {
  return chat.hostId === sessionHostId &&
    chat.userId !== null &&
    ownerUserId === chat.userId
    ? (chat.external ?? null)
    : null;
}

function threadHeaderFacts(
  s: OpenEpicState,
  chatId: string,
  sessionHostId: string,
  titleOwner: {
    readonly ownerUserId: string | null;
    readonly withheld: boolean;
  },
): ThreadHeaderFacts | null {
  const chats = s.chats.byId;
  if (!Object.hasOwn(chats, chatId)) return null;
  const chat = chats[chatId];
  if (!threadFactsMatchTile(chat, sessionHostId, titleOwner)) return null;
  const botChatId = chat.threadOf;
  if (botChatId === undefined) return null;
  const candidateBot = Object.hasOwn(chats, botChatId)
    ? chats[botChatId]
    : null;
  const parentMismatch =
    candidateBot !== null && knownChatAuthorityMismatch(chat, candidateBot);
  const bot = parentMismatch ? null : candidateBot;
  return {
    botChatId,
    botName:
      bot === null || bot.title.length === 0 ? BOT_NAME_FALLBACK : bot.title,
    botHostId: bot?.hostId ?? sessionHostId,
    botAvailable: bot !== null,
    botAppearance: bot?.appearance ?? null,
    title: chat.title,
    isTitleEditedByUser: chat.isTitleEditedByUser,
    anchorMessageId: parentMismatch ? null : (chat.anchorMessageId ?? null),
    updatedAt: chat.updatedAt,
    ownedByViewer: chat.ownedByViewer,
    external: threadExternalFacts(chat, sessionHostId, titleOwner.ownerUserId),
  };
}
