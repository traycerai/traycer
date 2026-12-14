import { use, useEffect, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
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
import { knownChatAuthorityMismatch } from "@/components/task-bots/chat-authority";
import { useEpicChatRecordHead } from "@/hooks/chats/use-epic-chat-record-head";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import {
  useHostQuery,
  useHostQueryEntryHash,
} from "@/hooks/host/use-host-query";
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
 * One read per thread and bot head, through the app's host query layer: the
 * opening line and the header of a tile name the same entry and share its
 * request, and the bot's head as this window holds it (its publication and
 * its record's update time) is part of the entry, so a new head is a new read.
 * While the read cannot be made (endpoint, lease or access lost, a published
 * copy) it is off and its entry dropped, so an old answer never returns with
 * the connection; it reads again once it can. The bot's chat open in this
 * window holding the message shows it present, and drops the entry too, so
 * closing that chat asks again rather than reviving an answer from before.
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
  const askable = useThreadHostAskable(
    client,
    thread.asked ? thread.hostId : null,
  );
  const reply = useThreadStartReply({
    taskId,
    chatId,
    thread,
    client,
    reading: thread.asked && askable && !seen,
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
): boolean {
  const readiness = useReactiveHostReadiness(client);
  const ownerPool = useChatOwnerPoolState(hostId);
  const accessLost = useEpicStore((s) => s.accessLost);
  return (
    hostId !== null &&
    !accessLost &&
    readiness.canExecute &&
    (ownerPool === "legacy" || ownerPool === "ready")
  );
}

/**
 * The host's reply for the thread while `reading`, `null` otherwise. Its
 * entry is dropped whenever reading stops, and it is asked again on focus
 * without cancelling a read already out.
 */
function useThreadStartReply(input: {
  readonly taskId: string;
  readonly chatId: string;
  readonly thread: ThreadStartInputs;
  readonly client: HostClient<HostRpcRegistry> | null;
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
  const entry = {
    client,
    method: "epic.readThreadStarts",
    params,
    cacheKeyIdentity: [
      thread.botChatId,
      botHead === null ? null : botHead.headSha256,
      thread.botUpdatedAt,
    ],
  } as const;
  const query = useHostQuery<HostRpcRegistry, "epic.readThreadStarts">({
    ...entry,
    options: {
      enabled: reading,
      // Only while the bot's record is hidden: otherwise a change of its
      // chat is a new entry, read at once.
      poll: thread.asked && !thread.botVisible,
    },
  });
  const entryHash = useHostQueryEntryHash<
    HostRpcRegistry,
    "epic.readThreadStarts"
  >(entry);
  const queryClient = useQueryClient();
  useEffect(() => {
    if (reading) return;
    queryClient.removeQueries({
      predicate: (candidate) => candidate.queryHash === entryHash,
    });
  }, [entryHash, queryClient, reading]);
  useRefetchOnWindowFocus(() =>
    reading ? query.refetch({ cancelRefetch: false }) : Promise.resolve(),
  );
  return reading ? (query.data ?? null) : null;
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
  if (bot !== null && knownChatAuthorityMismatch(anchored, bot)) {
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
