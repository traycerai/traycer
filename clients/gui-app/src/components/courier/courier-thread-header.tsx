import { use, useMemo, type ReactNode } from "react";
import { ChevronRight, MessagesSquare } from "lucide-react";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { useShallow } from "zustand/react/shallow";
import { useThreadStart } from "@/components/courier/use-thread-start";
import {
  hasThreadHeader,
  type TileChatOwner,
} from "@/components/courier/use-courier-chat";
import { BOT_CONNECTION_COPY } from "@/components/task-bots/bot-connections-copy";
import { ExternalProviderMark } from "@/components/task-bots/external-provider-mark";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { knownChatOwnerMismatch } from "@/components/task-bots/chat-authority";
import {
  openBotChat,
  threadMatchesTile,
  threadTitleAddress,
  type ThreadTitleOwner,
} from "@/components/courier/thread-tile-chat";
import { CourierThreadPathRow } from "@/components/courier/courier-thread-path-row";
import { threadPathRow, useThreadPath } from "@/components/courier/thread-path";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { Button } from "@/components/ui/button";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useOpenLink } from "@/lib/links/open-link";
import { useChatTitleOwner } from "@/lib/chats/chat-open-expectations";
import { displayTitle } from "@/lib/display-title";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { ExternalThreadOrigin } from "@traycer/protocol/host/epic/chat-records";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";

const BOT_NAME_FALLBACK = "Bot";

interface ThreadHeaderFacts {
  /** The thread stands under a worker, which the header does not name. */
  readonly isUnderWorker: boolean;
  readonly botChatId: string;
  readonly botName: string;
  readonly botAvailable: boolean;
  readonly botAppearance: ChatAppearance | null;
  readonly title: string;
  readonly isTitleEditedByUser: boolean;
  readonly external: ExternalThreadOrigin | null;
}

/**
 * The line over a thread: its bot, which opens the bot's chat, and the
 * thread's title; the title alone while its bot is a worker. A thread started from another thread names the whole way
 * there ({@link CourierThreadPathRow}). Nothing for any other chat. The
 * thread's Detailed view eye is under its composer, as every chat's is.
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
  /** Whether the tile is the live chat; a published copy is not. */
  readonly live: boolean;
  /**
   * Whose chat the tile's session says it is, once its snapshot is loaded;
   * `null` before then or when it says nothing.
   */
  readonly sessionOwnerUserId: string | null;
  /** The same session's owner read at the moment of a press. */
  readonly readSessionOwnerUserId: () => string | null;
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
  const start = useThreadStart(chatId);
  const tile = useMemo(
    () => ({ taskId, chatId, sessionHostId, owner, instanceId }),
    [chatId, instanceId, owner, sessionHostId, taskId],
  );
  const path = useThreadPath(tile, titleOwner, props.sessionOwnerUserId);
  // A phone tile names itself in its own bar above this line.
  const onPhone = use(MobileTileOpenTargetContext) !== null;
  if (facts === null) return null;
  if (path !== null) {
    const title = threadHeaderTitle(facts);
    return (
      <CourierThreadPathRow
        press={{ tile, readSessionOwnerUserId: props.readSessionOwnerUserId }}
        row={threadPathRow(path, {
          onPhone,
          // A live tile's bar names the thread by its own title.
          namedInTileBar:
            props.live && title === displayTitle(facts.title, "thread"),
        })}
        title={title}
        mark={<ThreadTitleMark facts={facts} />}
        // No vendor link: a connector origin is kept only on a thread whose
        // stored parent is its bot, never on one started from a thread.
        trailing={start === "removed" ? <DeletedMessageNote /> : null}
      />
    );
  }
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
      {facts.isUnderWorker ? null : (
        <>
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
                taskId={null}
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
        </>
      )}
      <ThreadTitle facts={facts} vendorUrl={vendorUrl} />
      {start === "removed" ? <DeletedMessageNote /> : null}
    </div>
  );
}

/** Takes a row of its own on a narrow tile, and sits inline on a wide one. */
function DeletedMessageNote(): ReactNode {
  return (
    <span className="basis-full text-muted-foreground @md/thread-header:basis-auto @md/thread-header:shrink-0">
      Started from a deleted message
    </span>
  );
}

/**
 * The thread's name as its header shows it: a connected thread's external
 * title until someone renames it.
 */
function threadHeaderTitle(facts: ThreadHeaderFacts): string {
  return displayTitle(
    facts.isTitleEditedByUser
      ? facts.title
      : facts.external?.title.trim() || facts.title,
    "thread",
  );
}

function ThreadTitleMark(props: {
  readonly facts: ThreadHeaderFacts;
}): ReactNode {
  const { external } = props.facts;
  return external === null ? (
    <ThreadMark className="size-3.5" />
  ) : (
    <ExternalProviderMark provider={external.provider} />
  );
}

function ThreadTitle(props: {
  readonly facts: ThreadHeaderFacts;
  readonly vendorUrl: string | null;
}): ReactNode {
  const { facts, vendorUrl } = props;
  return (
    <>
      <ThreadTitleMark facts={facts} />
      <b className="min-w-16 flex-1 truncate font-semibold text-foreground">
        {threadHeaderTitle(facts)}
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
      onClick={() => void openLink(props.url, "service", null)}
    >
      <span className="truncate">
        {BOT_CONNECTION_COPY.openIn(connectorProviderLabel(props.provider))}
      </span>
    </Button>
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
  titleOwner: ThreadTitleOwner,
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
  const ownerMismatch =
    candidateBot !== null && knownChatOwnerMismatch(chat, candidateBot);
  const bot = ownerMismatch ? null : candidateBot;
  return {
    isUnderWorker: bot?.chatKind === "agent",
    botChatId,
    botName: bot === null ? BOT_NAME_FALLBACK : displayTitle(bot.title, "bot"),
    botAvailable: bot !== null,
    botAppearance: bot?.appearance ?? null,
    title: chat.title,
    isTitleEditedByUser: chat.isTitleEditedByUser,
    external: threadExternalFacts(
      chat,
      owner.hostId ?? sessionHostId,
      titleOwner.ownerUserId,
    ),
  };
}
