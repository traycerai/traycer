import { use, useEffect, useEffectEvent, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type {
  ReadThreadStartsRequest,
  ReadThreadStartsResponse,
  ThreadStart,
  ThreadStartMessage,
  ThreadStartsReadResult,
} from "@traycer/protocol/host/epic/thread-starts";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  ThreadStartAnswerContext,
  type ThreadStartAnswer,
  type ThreadStartTile,
} from "@/components/courier/thread-start-tile-context";
import { useThreadAnchorSighting } from "@/components/courier/use-thread-anchor-text";
import { useEpicChatRecordHead } from "@/hooks/chats/use-epic-chat-record-head";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useRefetchOnWindowFocus } from "@/hooks/use-refetch-on-window-focus";
import { useWindowAttended } from "@/hooks/ui/use-window-attended";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  isStartedHostEntry,
  useChatOwnerPoolState,
} from "@/lib/chats/chat-owner-pool-state";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useChatHasOpenTile } from "@/lib/registries/chat-session-registry";
import { useHostBinding } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import {
  forgetThreadStartMessage,
  keepThreadStartMessage,
  useKeptThreadStartMessage,
} from "@/stores/courier/thread-start-message-store";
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
 * The thread's start as its tile read it ({@link useThreadStartRead}): the
 * opening line and the header both show this one answer, so they never
 * disagree and never read twice. `unknown` outside a tile that reads it.
 */
export function useThreadStart(chatId: string): ThreadStart {
  const shared = use(ThreadStartAnswerContext);
  return shared !== null && shared.chatId === chatId ? shared.start : "unknown";
}

/** The message the thread started from, by the same one read; `null` when not known. */
export function useThreadStartMessage(
  chatId: string,
): ThreadStartMessage | null {
  const shared = use(ThreadStartAnswerContext);
  return shared !== null && shared.chatId === chatId ? shared.message : null;
}

/**
 * Whether the thread's start message is still in its bot's chat, read once
 * for the tile it is drawn in: `present`, `removed`, or `unknown` whenever
 * nothing can say (a fresh thread, a published copy, a record that is not the
 * tile's or a bot that is another's, the computer that holds it unreachable
 * or not yet answering, access lost, an older computer).
 *
 * Declarative: one host query entry whose key names everything that scopes
 * the answer (the viewer, the serving host, the task, the thread, the bot,
 * the bot's head as this window holds it, and whether the read is on), and an
 * answer derived on every render from that entry alone
 * ({@link answerOfQuery}). Nothing is dropped or reset by hand: a read that
 * goes off (endpoint, lease or access lost, a published copy, the message
 * seen in this window) moves to another key, and when it comes back the
 * entry must be read again before its answer shows. While the viewer may use
 * the task, a tile of the bot's chat open in this window that holds the
 * message shows it present.
 *
 * With it, the message itself: as the bot's chat held in this window has it,
 * else as the computer answered, else as this window last knew it
 * (`thread-start-message-store.ts`), so a read that cannot answer for a while
 * does not take it off the screen. None once it is removed, access is lost or
 * the computer refuses the viewer.
 */
export function useThreadStartRead(input: {
  readonly taskId: string;
  readonly chatId: string;
  readonly tile: ThreadStartTile;
  /** Whether the tile can be seen: a hidden one asks only on a real change. */
  readonly visible: boolean;
}): Omit<ThreadStartAnswer, "chatId"> {
  const { taskId, chatId, tile } = input;
  const thread = useEpicStore(
    useShallow((s) => threadStartInputs(s, chatId, tile)),
  );
  const accessLost = useEpicStore((s) => s.accessLost);
  const botTileOpen = useChatHasOpenTile(taskId, thread.botChatId);
  const sighting = useThreadAnchorSighting({
    taskId,
    botChatId: thread.botChatId,
    botHostId: thread.botHostId ?? thread.hostId,
    anchorMessageId: thread.anchorMessageId,
  });
  const seen = sighting.seen && botTileOpen && !accessLost;
  const client = useThreadHostClient(thread.hostId);
  const host = useThreadHostAskable(
    client,
    thread.asked ? thread.hostId : null,
  );
  const { reply, forbidden } = useThreadStartReply({
    taskId,
    chatId,
    thread,
    client,
    viewerUserId: host.viewerUserId,
    reading: thread.asked && host.askable && !seen,
    visible: input.visible,
  });
  const answer =
    reply === null
      ? null
      : threadResultInReply(reply, chatId, thread.ownerUserId);
  const start = seen ? "present" : (answer?.start ?? "unknown");
  const message = useStandingStartMessage({
    taskId,
    chatId,
    known: sighting.message ?? answer?.message ?? null,
    gone: start === "removed" || forbidden,
    readable: thread.asked && !accessLost,
  });
  return { start, message };
}

/**
 * The message to show: the one known now, else the one this window last knew,
 * which is kept for the next time nothing can say and forgotten once gone.
 */
function useStandingStartMessage(input: {
  readonly taskId: string;
  readonly chatId: string;
  readonly known: ThreadStartMessage | null;
  /** The message was removed, or the viewer is refused it. */
  readonly gone: boolean;
  readonly readable: boolean;
}): ThreadStartMessage | null {
  const { taskId, chatId, gone } = input;
  const kept = useKeptThreadStartMessage(taskId, chatId);
  const message = input.readable && !gone ? (input.known ?? kept) : null;
  useEffect(() => {
    if (gone) forgetThreadStartMessage(taskId, chatId);
    else if (message !== null) keepThreadStartMessage(taskId, chatId, message);
  }, [chatId, message, gone, taskId]);
  return message;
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
 * and the viewer's sign-in, its lease is ready (or it has none, or is awake by
 * the server's word), and the task has not lost the viewer's access. `hostId`
 * is `null` when there is nothing to ask, which subscribes to nothing.
 */
function useThreadHostAskable(
  client: HostClient<HostRpcRegistry> | null,
  hostId: string | null,
): { readonly askable: boolean; readonly viewerUserId: string | null } {
  const readiness = useReactiveHostReadiness(client);
  const ownerPool = useChatOwnerPoolState(hostId);
  const entry = useHostDirectoryEntry(hostId);
  const accessLost = useEpicStore((s) => s.accessLost);
  return {
    askable:
      hostId !== null &&
      !accessLost &&
      readiness.canExecute &&
      (ownerPool === "legacy" ||
        ownerPool === "ready" ||
        (ownerPool !== "offline" && isStartedHostEntry(entry))),
    viewerUserId: readiness.requestContextUserId,
  };
}

/**
 * The host's reply for the thread, derived from the current key's entry
 * alone ({@link answerOfQuery}). Asked again on focus without cancelling a
 * read already out, and, while the bot's record is hidden, a few times more
 * ({@link useThreadStartReasks}).
 */
function useThreadStartReply(input: {
  readonly taskId: string;
  readonly chatId: string;
  readonly thread: ThreadStartInputs;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly viewerUserId: string | null;
  readonly reading: boolean;
  readonly visible: boolean;
}): {
  readonly reply: ReadThreadStartsResponse | null;
  readonly forbidden: boolean;
} {
  const { taskId, chatId, thread, client, reading } = input;
  const botHead = useEpicChatRecordHead(
    taskId,
    thread.botUserId,
    thread.botHostId ?? thread.hostId,
    thread.botChatId,
  );
  const params: ReadThreadStartsRequest = {
    epicId: taskId,
    threads: [{ chatId, ownerUserId: thread.ownerUserId }],
  };
  // Everything that scopes the answer is in the key, the read's own on/off
  // included: a read that comes back on reaches its entry anew, which must
  // be read again before it answers.
  const cacheKeyIdentity = [
    input.viewerUserId,
    thread.botChatId,
    botHead === null ? null : botHead.headSha256,
    thread.botUpdatedAt,
    reading,
  ];
  const query = useHostQuery<HostRpcRegistry, "epic.readThreadStarts">({
    client,
    method: "epic.readThreadStarts",
    params,
    cacheKeyIdentity,
    options: {
      enabled: reading,
      // An entry reached again is read again at once, whatever the app's
      // default freshness.
      staleTime: 0,
    },
  });
  const restartReasks = useThreadStartReasks({
    // Only while the bot's record is hidden: otherwise a change of its chat
    // is a new entry, read at once.
    active: reading && !thread.botVisible && input.visible,
    entry: JSON.stringify(cacheKeyIdentity),
    fetching: query.isFetching,
    refused: isLastingRefusal(query.error),
    refetch: () => query.refetch({ cancelRefetch: false }),
  });
  useRefetchOnWindowFocus(() => {
    restartReasks();
    return reading
      ? query.refetch({ cancelRefetch: false })
      : Promise.resolve();
  });
  return {
    reply: answerOfQuery(query, reading),
    forbidden: reading && isForbidden(query.error),
  };
}

/**
 * How long after each settled read a thread whose bot record is hidden asks
 * again, and how many times: then it stops until a real change (the window
 * regained, the read back on after a reconnect, the bot's record or head
 * moving, which is a new entry).
 */
const REASK_DELAYS_MS = [20_000, 40_000, 80_000] as const;

/**
 * Asks the current entry again on {@link REASK_DELAYS_MS} while `active`, the
 * window is attended and the last answer is not a lasting refusal. Counts
 * start over for a new entry and when the returned function is called.
 */
function useThreadStartReasks(input: {
  readonly active: boolean;
  readonly entry: string;
  readonly fetching: boolean;
  readonly refused: boolean;
  readonly refetch: () => Promise<unknown>;
}): () => void {
  const { active, entry, fetching, refused } = input;
  const attended = useWindowAttended();
  const [episode, setEpisode] = useState({ entry, asked: 0 });
  // Every entry reached starts its own count, an entry reached again (the
  // read off and on again, as across a reconnect) included.
  if (episode.entry !== entry) setEpisode({ entry, asked: 0 });
  const asked = episode.entry === entry ? episode.asked : 0;
  const reask = useEffectEvent(() => {
    void input.refetch();
  });
  useEffect(() => {
    if (!active || !attended || fetching || refused) return;
    if (asked >= REASK_DELAYS_MS.length) return;
    const delay = REASK_DELAYS_MS[asked];
    const timer = setTimeout(() => {
      setEpisode({ entry, asked: asked + 1 });
      reask();
    }, delay);
    return () => {
      clearTimeout(timer);
    };
  }, [active, asked, attended, entry, fetching, refused]);
  return () => {
    setEpisode({ entry, asked: 0 });
  };
}

/** A refusal asking again cannot change: no access, or a computer without the read. */
function isLastingRefusal(error: unknown): boolean {
  return (
    isForbidden(error) ||
    (error instanceof HostRpcError && error.code === "E_HOST_UNSUPPORTED")
  );
}

function isForbidden(error: unknown): boolean {
  return error instanceof HostRpcError && error.code === "FORBIDDEN";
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
  tile: ThreadStartTile,
): ThreadStartInputs {
  const chats = s.chats.byId;
  const thread = Object.hasOwn(chats, chatId) ? chats[chatId] : null;
  // A published copy (not live) is never asked: it claims nothing.
  const anchored =
    !tile.live || thread === null ? null : tilesAnchoredThread(thread, tile);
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
 * id, never by its place in the list; `null` for none, or more than one.
 */
function threadResultInReply(
  reply: ReadThreadStartsResponse,
  chatId: string,
  ownerUserId: string,
): ThreadStartsReadResult | null {
  const matches = reply.threads.filter(
    (thread) => thread.chatId === chatId && thread.ownerUserId === ownerUserId,
  );
  return matches.length === 1 ? matches[0] : null;
}
