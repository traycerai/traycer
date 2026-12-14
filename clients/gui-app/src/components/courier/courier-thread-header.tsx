import type { ReactNode } from "react";
import { ChevronRight, MessagesSquare } from "lucide-react";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { useShallow } from "zustand/react/shallow";
import { useThreadAnchorText } from "@/components/courier/use-thread-anchor-text";
import { useThreadStart } from "@/components/courier/use-thread-start";
import {
  hasThreadHeader,
  type TileChatOwner,
} from "@/components/courier/use-courier-chat";
import { BOT_CONNECTION_COPY } from "@/components/task-bots/bot-connections-copy";
import { ExternalProviderMark } from "@/components/task-bots/external-provider-mark";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { knownChatAuthorityMismatch } from "@/components/task-bots/chat-authority";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { Button } from "@/components/ui/button";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useOpenLink } from "@/lib/links/open-link";
import {
  readChatTitleOwner,
  useChatTitleOwner,
} from "@/lib/chats/chat-open-expectations";
import {
  openInBotsPaneOnLeft,
  taskChatTileRef,
} from "@/lib/bots-in-tasks/open-task-pane";
import { displayTitle } from "@/lib/display-title";
import { threadDisplayTitle } from "@/lib/bots-in-tasks/start-thread";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { ExternalThreadOrigin } from "@traycer/protocol/host/epic/chat-records";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";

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
  readonly external: ExternalThreadOrigin | null;
}

/**
 * The line over a thread: its bot, which opens the bot's chat, and the
 * thread's title. Nothing for any other chat. The thread's Detailed view eye
 * is under its composer, as every chat's is.
 */
export function CourierThreadHeader(props: {
  readonly taskId: string;
  readonly chatId: string;
  /** The host the thread's tab is bound to. */
  readonly sessionHostId: string;
  /** Whose chat the tile shows: a record of anyone else's is another chat. */
  readonly owner: TileChatOwner;
  /** The tile's instance, which an unconfirmed open of the chat withholds. */
  readonly instanceId: string;
}): ReactNode {
  const { taskId, chatId, sessionHostId, owner, instanceId } = props;
  const titleOwner = useChatTitleOwner(
    threadTitleAddress(taskId, chatId, sessionHostId, owner),
    instanceId,
    owner.userId ?? undefined,
  );
  const facts = useEpicStore(
    useShallow((s) =>
      threadHeaderFacts(s, { chatId, sessionHostId, owner }, titleOwner),
    ),
  );
  const anchorText = useThreadAnchorText({
    taskId,
    botChatId: facts?.botChatId ?? chatId,
    botHostId: facts?.botHostId ?? null,
    anchorMessageId: facts?.anchorMessageId ?? null,
  });
  const start = useThreadStart({ taskId, chatId });
  if (facts === null) return null;
  const vendorUrl = facts.external?.url ?? null;
  return (
    <div
      data-testid="courier-thread-header"
      // On touch its buttons, 28px tall, get a finger-sized hit area.
      data-mobile-shell-touch-scope=""
      // A container, so the deleted-message notice takes a row of its own
      // on a narrow tile instead of being squeezed beside a long name.
      className="@container/thread-header flex min-w-0 shrink-0 flex-wrap items-center gap-1.5 border-b border-border px-4 py-2 text-ui-sm"
    >
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={`Open ${facts.botName}`}
        disabled={!facts.botAvailable}
        // `shrink` undoes the button's own `shrink-0` and the cap leaves the
        // thread's title room, so a long bot name truncates.
        className="min-w-0 max-w-1/2 shrink"
        onClick={() => {
          openBotChat({
            taskId,
            threadChatId: chatId,
            botChatId: facts.botChatId,
            sessionHostId,
            owner,
            instanceId,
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
      {start === "removed" ? (
        <span className="basis-full text-muted-foreground @md/thread-header:basis-auto @md/thread-header:shrink-0">
          Started from a deleted message
        </span>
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
        <ThreadMark className="size-3.5" />
      ) : (
        <ExternalProviderMark provider={facts.external.provider} />
      )}
      <b className="min-w-16 flex-1 truncate font-semibold text-foreground">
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
  readonly owner: TileChatOwner;
  readonly instanceId: string;
}): void {
  const { taskId, threadChatId, botChatId, sessionHostId, owner } = input;
  const titleOwner = readChatTitleOwner(
    threadTitleAddress(taskId, threadChatId, sessionHostId, owner),
    input.instanceId,
    owner.userId ?? undefined,
  );
  if (titleOwner.withheld) return;
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return;
  const state = handle.store.getState();
  const chats = state.chats.byId;
  if (!Object.hasOwn(chats, botChatId)) return;
  if (!hasThreadHeader(state, threadChatId, owner)) return;
  const thread = chats[threadChatId];
  const bot = chats[botChatId];
  if (
    thread.threadOf !== botChatId ||
    !threadMatchesTile(thread, sessionHostId, owner, titleOwner) ||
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

/**
 * The address the tile's open-expectation is filed under: the thread's owning
 * computer when the tile names one, else the host its tab is bound to.
 */
function threadTitleAddress(
  taskId: string,
  chatId: string,
  sessionHostId: string,
  owner: TileChatOwner,
): {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
} {
  return { epicId: taskId, chatId, hostId: owner.hostId ?? sessionHostId };
}

/**
 * Whether the record is the tile's chat: not while an unconfirmed open
 * withholds the tile, and not when its computer or its owner is known to be
 * another.
 */
function threadMatchesTile(
  chat: ChatProjection,
  sessionHostId: string,
  owner: TileChatOwner,
  titleOwner: {
    readonly ownerUserId: string | null;
    readonly withheld: boolean;
  },
): boolean {
  const tileHostId = owner.hostId ?? sessionHostId;
  return (
    !titleOwner.withheld &&
    (chat.hostId === null || chat.hostId === tileHostId) &&
    (titleOwner.ownerUserId === null ||
      chat.userId === null ||
      titleOwner.ownerUserId === chat.userId)
  );
}

/**
 * The thread's external origin, only when its computer and its owner are both
 * known and both the tile's: a vendor link is never shown for a record the
 * tile cannot prove is its own.
 */
function threadExternalFacts(
  chat: ChatProjection,
  tileHostId: string,
  ownerUserId: string | null,
): ExternalThreadOrigin | null {
  return chat.hostId === tileHostId &&
    chat.userId !== null &&
    ownerUserId === chat.userId
    ? (chat.external ?? null)
    : null;
}

function threadHeaderFacts(
  s: OpenEpicState,
  tile: {
    readonly chatId: string;
    readonly sessionHostId: string;
    readonly owner: TileChatOwner;
  },
  titleOwner: {
    readonly ownerUserId: string | null;
    readonly withheld: boolean;
  },
): ThreadHeaderFacts | null {
  const { chatId, sessionHostId, owner } = tile;
  if (!hasThreadHeader(s, chatId, owner)) return null;
  const chats = s.chats.byId;
  const chat = chats[chatId];
  if (!threadMatchesTile(chat, sessionHostId, owner, titleOwner)) return null;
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
    external: threadExternalFacts(
      chat,
      owner.hostId ?? sessionHostId,
      titleOwner.ownerUserId,
    ),
  };
}
