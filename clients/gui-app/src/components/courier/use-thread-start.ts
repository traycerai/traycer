import { use, useEffect, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useShallow } from "zustand/react/shallow";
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

/** The thread a tile shows, as the opening line and the header both see it. */
type ThreadStartIdentity = {
  /** The host that holds the thread, and so its bot: the one asked. */
  readonly hostId: string;
  readonly ownerUserId: string;
  readonly anchorMessageId: string;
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
  const identity = useEpicStore(
    useShallow((s) => threadStartIdentity(s, chatId, tile)),
  );
  const accessLost = useEpicStore((s) => s.accessLost);
  const botHead = useEpicChatRecordHead(
    taskId,
    identity?.botUserId ?? null,
    identity?.botChatId ?? chatId,
  );
  const seen = useThreadAnchorSeen({
    taskId,
    botChatId: identity?.botChatId ?? chatId,
    botHostId: identity?.botHostId ?? identity?.hostId ?? null,
    anchorMessageId: identity?.anchorMessageId ?? null,
  });
  const binding = useHostBinding();
  const hostId = identity?.hostId ?? null;
  const client = useMemo(
    () => (hostId === null ? null : resolveNamedHostClient(binding, hostId)),
    [binding, hostId],
  );
  const readiness = useReactiveHostReadiness(client);
  const ownerPool = useChatOwnerPoolState(tile?.live === true ? hostId : null);
  const reading =
    tile?.live === true &&
    identity !== null &&
    !accessLost &&
    !seen &&
    readiness.canExecute &&
    (ownerPool === "legacy" || ownerPool === "ready");
  const params: ReadThreadStartsRequest = {
    epicId: taskId,
    threads: [{ chatId, ownerUserId: identity?.ownerUserId ?? "" }],
  };
  const entry = {
    client,
    method: "epic.readThreadStarts",
    params,
    cacheKeyIdentity: [
      identity?.botChatId ?? null,
      botHead?.headSha256 ?? null,
      identity?.botUpdatedAt ?? null,
    ],
  } as const;
  const query = useHostQuery<HostRpcRegistry, "epic.readThreadStarts">({
    ...entry,
    options: {
      enabled: reading,
      // Only while the bot's record is hidden: otherwise a change of its
      // chat is a new entry, read at once.
      poll: identity !== null && !identity.botVisible,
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
  if (seen) return "present";
  if (!reading || identity === null || query.data === undefined) {
    return "unknown";
  }
  return threadStartFromReply(query.data, chatId, identity.ownerUserId);
}

/**
 * The thread the tile shows, or `null` when there is no start to ask about
 * for it: not a thread, a fresh one, a record that is not the tile's (another
 * computer or person), or a bot record whose computer or owner is another's.
 * A hidden bot record is no reason: its threads still answer.
 */
function threadStartIdentity(
  s: OpenEpicState,
  chatId: string,
  tile: ThreadStartTile | null,
): ThreadStartIdentity | null {
  if (tile === null) return null;
  const chats = s.chats.byId;
  if (!Object.hasOwn(chats, chatId)) return null;
  const thread = chats[chatId];
  const botChatId = thread.threadOf;
  const anchorMessageId = thread.anchorMessageId ?? null;
  const tileHostId = tile.owner.hostId ?? tile.sessionHostId;
  if (
    botChatId === undefined ||
    anchorMessageId === null ||
    thread.hostId === null ||
    thread.hostId !== tileHostId ||
    thread.userId === null ||
    (tile.owner.userId !== null && tile.owner.userId !== thread.userId)
  ) {
    return null;
  }
  const bot = Object.hasOwn(chats, botChatId) ? chats[botChatId] : null;
  if (bot !== null && knownChatAuthorityMismatch(thread, bot)) return null;
  return {
    hostId: thread.hostId,
    ownerUserId: thread.userId,
    anchorMessageId,
    botChatId,
    botVisible: bot !== null,
    botHostId: bot?.hostId ?? null,
    botUserId: bot?.userId ?? null,
    botUpdatedAt: bot?.updatedAt ?? null,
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
  const [only, ...more] = reply.threads.filter(
    (thread) => thread.chatId === chatId && thread.ownerUserId === ownerUserId,
  );
  return only !== undefined && more.length === 0 ? only.start : "unknown";
}
