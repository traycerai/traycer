import { use, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type {
  ReadThreadStartsRequest,
  ReadThreadStartsResponse,
  ThreadStart,
} from "@traycer/protocol/host/epic/thread-starts";
import {
  ThreadStartTileContext,
  type ThreadStartTile,
} from "@/components/courier/thread-start-tile-context";
import { useThreadAnchorSeen } from "@/components/courier/use-thread-anchor-text";
import { useEpicChatRecordHead } from "@/hooks/chats/use-epic-chat-record-head";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useRefetchOnWindowFocus } from "@/hooks/use-refetch-on-window-focus";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useChatOwnerPoolState } from "@/lib/chats/chat-owner-pool-state";
import { useHostBinding } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/**
 * The thread a tile shows, as the opening line and the header both see it,
 * with neutral values when there is no start to ask about (`asked: false`).
 */
type ThreadStartInputs = {
  readonly asked: boolean;
  /** The host that holds the thread, and so its bot: the one asked. */
  readonly hostId: string | null;
  readonly ownerUserId: string;
  readonly anchorMessageId: string | null;
  readonly botChatId: string;
  /** Whether this window holds the bot's record; the three below are `null` when not. */
  readonly botVisible: boolean;
  readonly botHostId: string | null;
  readonly botUserId: string | null;
  readonly botUpdatedAt: number | null;
};

/**
 * Whether the thread's start message is still in its bot's chat, for the
 * tile it is drawn in: `present`, `removed`, or `unknown` whenever nothing
 * can say (a fresh thread, a published copy, a record that is not the tile's
 * or a bot that is another's, the computer that holds it unreachable or not
 * yet answering, access lost, an older computer).
 *
 * Declarative: one host query entry whose key names everything that scopes
 * the answer (the viewer, the serving host, the task, the thread, the bot,
 * the bot's head as this window holds it, and whether the read is on), and an
 * answer derived on every render from that entry alone
 * ({@link answerOfQuery}). The opening line and the header of a tile name the
 * same entry and share its request. Nothing is dropped or reset by hand: a
 * read that goes off (endpoint, lease or access lost, a published copy, the
 * message seen in this window) moves to another key, and when it comes back
 * the entry must be read again before its answer shows. The bot's chat open
 * in this window holding the message shows it present.
 */
export function useThreadStart(input: {
  readonly taskId: string;
  readonly chatId: string;
}): ThreadStart {
  const { taskId, chatId } = input;
  const tile = use(ThreadStartTileContext);
  const thread = useEpicStore(
    useShallow((s) => threadStartInputs(s, chatId, tile)),
  );
  const seen = useThreadAnchorSeen({
    taskId,
    botChatId: thread.botChatId,
    botHostId: thread.botHostId ?? thread.hostId,
    anchorMessageId: thread.anchorMessageId,
  });
  const client = useThreadHostClient(thread.hostId);
  const host = useThreadHostAskable(
    client,
    thread.asked ? thread.hostId : null,
  );
  const reply = useThreadStartReply({
    taskId,
    chatId,
    thread,
    client,
    viewerUserId: host.viewerUserId,
    reading: thread.asked && host.askable && !seen,
  });
  if (seen) return "present";
  return reply === null
    ? "unknown"
    : threadStartFromReply(reply, chatId, thread.ownerUserId);
}

/** The requester for the host that holds the thread. */
function useThreadHostClient(
  hostId: string | null,
): HostClient<HostRpcRegistry> | null {
  const binding = useHostBinding();
  return useMemo(
    () => (hostId === null ? null : resolveNamedHostClient(binding, hostId)),
    [binding, hostId],
  );
}

/**
 * Whether the host that holds the thread can be asked now: it has an endpoint
 * and the viewer's sign-in, its lease is ready (or it has none), and the task
 * has not lost the viewer's access. `hostId` is `null` when there is nothing
 * to ask, which subscribes to nothing.
 */
function useThreadHostAskable(
  client: HostClient<HostRpcRegistry> | null,
  hostId: string | null,
): { readonly askable: boolean; readonly viewerUserId: string | null } {
  const readiness = useReactiveHostReadiness(client);
  const ownerPool = useChatOwnerPoolState(hostId);
  const accessLost = useEpicStore((s) => s.accessLost);
  return {
    askable:
      hostId !== null &&
      !accessLost &&
      readiness.canExecute &&
      (ownerPool === "legacy" || ownerPool === "ready"),
    viewerUserId: readiness.requestContextUserId,
  };
}

/**
 * The host's reply for the thread, derived from the current key's entry
 * alone ({@link answerOfQuery}). Asked again on focus without cancelling a
 * read already out.
 */
function useThreadStartReply(input: {
  readonly taskId: string;
  readonly chatId: string;
  readonly thread: ThreadStartInputs;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly viewerUserId: string | null;
  readonly reading: boolean;
}): ReadThreadStartsResponse | null {
  const { taskId, chatId, thread, client, reading } = input;
  const botHead = useEpicChatRecordHead(
    taskId,
    thread.botUserId,
    thread.botChatId,
  );
  const params: ReadThreadStartsRequest = {
    epicId: taskId,
    threads: [{ chatId, ownerUserId: thread.ownerUserId }],
  };
  const query = useHostQuery<HostRpcRegistry, "epic.readThreadStarts">({
    client,
    method: "epic.readThreadStarts",
    params,
    // Everything that scopes the answer is in the key, the read's own
    // on/off included: a read that comes back on reaches its entry anew,
    // which must be read again before it answers.
    cacheKeyIdentity: [
      input.viewerUserId,
      thread.botChatId,
      botHead === null ? null : botHead.headSha256,
      thread.botUpdatedAt,
      reading,
    ],
    options: {
      enabled: reading,
      // An entry reached again is read again at once, whatever the app's
      // default freshness.
      staleTime: 0,
      // Only while the bot's record is hidden: otherwise a change of its
      // chat is a new entry, read at once.
      poll: thread.asked && !thread.botVisible,
    },
  });
  useRefetchOnWindowFocus(() =>
    reading ? query.refetch({ cancelRefetch: false }) : Promise.resolve(),
  );
  return answerOfQuery(query, reading);
}

/**
 * A reply only from a read that is on now and succeeded for this key since
 * this view reached the key: never data from before (a cached entry reached
 * again, a placeholder), never while the entry is in error (a failed refetch
 * included), never while the read is off.
 */
function answerOfQuery(
  query: {
    readonly status: "pending" | "error" | "success";
    readonly isPlaceholderData: boolean;
    readonly isFetchedAfterMount: boolean;
    readonly data: ReadThreadStartsResponse | undefined;
  },
  reading: boolean,
): ReadThreadStartsResponse | null {
  if (
    !reading ||
    query.status !== "success" ||
    query.isPlaceholderData ||
    !query.isFetchedAfterMount
  ) {
    return null;
  }
  return query.data ?? null;
}

const NOT_ASKED: Omit<ThreadStartInputs, "botChatId"> = {
  asked: false,
  hostId: null,
  ownerUserId: "",
  anchorMessageId: null,
  botVisible: true,
  botHostId: null,
  botUserId: null,
  botUpdatedAt: null,
};

/**
 * The thread the tile shows, or neutral inputs when there is no start to ask
 * about for it: a published copy, not a thread, a fresh one, a record that is not the tile's
 * (another computer or person), or a bot record whose computer or owner is
 * another's. A hidden bot record is no reason: its threads still answer.
 */
function threadStartInputs(
  s: OpenEpicState,
  chatId: string,
  tile: ThreadStartTile | null,
): ThreadStartInputs {
  const chats = s.chats.byId;
  const thread = Object.hasOwn(chats, chatId) ? chats[chatId] : null;
  // A published copy (not live) is never asked: it claims nothing.
  const anchored =
    tile === null || !tile.live || thread === null
      ? null
      : tilesAnchoredThread(thread, tile);
  if (anchored === null) return { ...NOT_ASKED, botChatId: chatId };
  const bot = Object.hasOwn(chats, anchored.botChatId)
    ? chats[anchored.botChatId]
    : null;
  if (bot !== null && botIsAnothers(anchored, bot)) {
    return { ...NOT_ASKED, botChatId: anchored.botChatId };
  }
  return {
    asked: true,
    ...anchored,
    botVisible: bot !== null,
    botHostId: bot === null ? null : bot.hostId,
    botUserId: bot === null ? null : bot.userId,
    botUpdatedAt: bot === null ? null : bot.updatedAt,
  };
}

/**
 * Whether the bot record is known to be another computer's or another
 * person's. Each field it carries is compared on its own: one that differs
 * from the thread's is a conflict, one it leaves out is not.
 */
function botIsAnothers(
  thread: { readonly hostId: string; readonly userId: string },
  bot: ChatProjection,
): boolean {
  return (
    (bot.hostId !== null && bot.hostId !== thread.hostId) ||
    (bot.userId !== null && bot.userId !== thread.userId)
  );
}

/** The record's start, when it is the tile's thread and started from a message. */
function tilesAnchoredThread(
  thread: ChatProjection,
  tile: ThreadStartTile,
): {
  readonly hostId: string;
  readonly userId: string;
  readonly ownerUserId: string;
  readonly anchorMessageId: string;
  readonly botChatId: string;
} | null {
  const { threadOf, anchorMessageId, hostId, userId } = thread;
  if (threadOf === undefined || anchorMessageId === undefined) return null;
  if (hostId !== (tile.owner.hostId ?? tile.sessionHostId)) return null;
  if (userId === null) return null;
  if (tile.owner.userId !== null && tile.owner.userId !== userId) return null;
  return {
    hostId,
    userId,
    ownerUserId: userId,
    anchorMessageId,
    botChatId: threadOf,
  };
}

/**
 * The one answer a reply holds for the thread, found by its owner and chat
 * id, never by its place in the list; none, or more than one, is `unknown`.
 */
function threadStartFromReply(
  reply: ReadThreadStartsResponse,
  chatId: string,
  ownerUserId: string,
): ThreadStart {
  const matches = reply.threads.filter(
    (thread) => thread.chatId === chatId && thread.ownerUserId === ownerUserId,
  );
  return matches.length === 1 ? matches[0].start : "unknown";
}
